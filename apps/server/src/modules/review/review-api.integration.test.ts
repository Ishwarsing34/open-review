/** Dashboard read API and re-index against the real dev database (queues faked). */
import 'dotenv/config';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const added: { name: string; data: any }[] = [];
vi.mock('../webhook/queues.js', () => ({
    repoIndexQueue: { add: async (name: string, data: unknown) => added.push({ name, data: data as any }) },
    reviewQueue: { add: async () => undefined },
}));

const { default: prisma } = await import('@repo/db');
const dbUp = await prisma.$queryRaw`select 1`.then(
    () => true,
    () => false,
);

const USER = 'it-user-review-api';
const OTHER = 'it-user-review-api-other';
const ids = { repo: '', reviews: [] as string[], runs: [] as string[] };

describe.skipIf(!dbUp)('review API (integration)', async () => {
    const svc = await import('./service.js');
    const gh = await import('../github/service.js');

    beforeAll(async () => {
        await prisma.user.deleteMany({ where: { id: { in: [USER, OTHER] } } });
        for (const id of [USER, OTHER]) {
            await prisma.user.create({ data: { id, name: id, email: `${id}@example.com` } });
        }
        const inst = await prisma.installation.create({
            data: { installationId: 'it-review-api-1', accountLogin: 'acme', accountType: 'User', userId: USER },
        });
        const repo = await prisma.repository.create({
            data: {
                githubId: 'it-review-api-repo',
                name: 'shop',
                owner: 'acme',
                fullName: 'acme/shop',
                url: 'https://github.com/acme/shop',
                userId: USER,
                installationId: inst.id,
            },
        });
        ids.repo = repo.id;
        // 5 reviews, created a minute apart (oldest first); review 0 gets two runs, comments and events.
        for (let i = 0; i < 5; i++) {
            const r = await prisma.review.create({
                data: {
                    repositoryId: repo.id,
                    prNumber: 100 + i,
                    prTitle: `PR ${i}`,
                    prUrl: `https://github.com/acme/shop/pull/${100 + i}`,
                    issues: [],
                    status: i === 1 ? 'failed' : i === 2 ? 'analyzing' : 'completed',
                    summaryCommentId: BigInt('9007199254740993'), // > 2^53: must not break JSON
                    createdAt: new Date(Date.now() - (5 - i) * 60_000),
                },
            });
            ids.reviews.push(r.id);
        }
        const r0 = ids.reviews[0]!;
        const run1 = await prisma.reviewRun.create({
            data: {
                reviewId: r0,
                headSha: 'a'.repeat(40),
                status: 'completed',
                summary: 'first',
                checkRunId: BigInt(1),
            },
        });
        const run2 = await prisma.reviewRun.create({
            data: {
                reviewId: r0,
                headSha: 'b'.repeat(40),
                baseSha: 'a'.repeat(40),
                kind: 'incremental',
                status: 'completed',
                summary: '## latest summary',
                createdAt: new Date(Date.now() + 1000),
            },
        });
        ids.runs.push(run1.id, run2.id);
        await prisma.review.update({ where: { id: r0 }, data: { latestRunId: run2.id } });
        const comment = (fp: string, severity: string, state: string, path: string, runId: string, gh?: bigint) =>
            prisma.reviewComment.create({
                data: {
                    reviewId: r0,
                    runId,
                    fingerprint: fp,
                    path,
                    line: 3,
                    severity,
                    category: 'bug',
                    title: fp,
                    body: 'body',
                    state,
                    ...(gh ? { githubCommentId: gh } : {}),
                },
            });
        await comment('f1', 'critical', 'open', 'src/a.ts', run1.id, BigInt('9007199254740995'));
        await comment('f2', 'warning', 'resolved', 'src/a.ts', run1.id);
        await comment('f3', 'suggestion', 'open', 'src/b.ts', run2.id);
        for (const [runId, type] of [
            [run1.id, 'REVIEW_STARTED'],
            [run1.id, 'REVIEW_COMPLETED'],
            [run2.id, 'REVIEW_STARTED'],
        ] as const) {
            await prisma.reviewEvent.create({
                data: { reviewId: r0, runId, type, stage: 'x', status: 'success', message: type },
            });
        }
    });

    afterAll(async () => {
        await prisma.user.deleteMany({ where: { id: { in: [USER, OTHER] } } });
        await prisma.$disconnect();
    });

    it('paginates history newest first with a cursor, without duplicates or gaps', async () => {
        const p1 = await svc.getUserReviewHistory(USER, { limit: 2 });
        expect(p1.items.map((r) => r.prNumber)).toEqual([104, 103]);
        expect(p1.nextCursor).toBe(p1.items[1]!.id);
        const p2 = await svc.getUserReviewHistory(USER, { limit: 2, cursor: p1.nextCursor! });
        const p3 = await svc.getUserReviewHistory(USER, { limit: 2, cursor: p2.nextCursor! });
        expect([...p2.items, ...p3.items].map((r) => r.prNumber)).toEqual([102, 101, 100]);
        expect(p3.nextCursor).toBeNull();

        const first = p3.items.at(-1)!;
        expect(first.openIssues).toEqual({ critical: 1, warning: 0, suggestion: 1 });
        expect(first.runCount).toBe(2);
        expect(first.latestRun).toMatchObject({ headSha: 'b'.repeat(40), kind: 'incremental' });
        expect(first).not.toHaveProperty('review'); // no summary text in list items
        expect(() => JSON.stringify(p1)).not.toThrow();
    });

    it('filters by repository and status, and never shows other users’ reviews', async () => {
        expect((await svc.getUserReviewHistory(USER, { repo: 'shop' })).items).toHaveLength(5);
        expect((await svc.getUserReviewHistory(USER, { repo: 'acme/shop', status: 'failed' })).items).toHaveLength(1);
        expect((await svc.getUserReviewHistory(USER, { repo: 'other' })).items).toHaveLength(0);
        expect((await svc.getUserReviewHistory(OTHER)).items).toHaveLength(0);
    });

    it('computes stats with aggregates', async () => {
        const s = await svc.getUserReviewStats(USER);
        expect(s).toMatchObject({
            total: 5,
            completed: 3,
            failed: 1,
            pending: 1,
            critical: 1,
            warning: 1,
            suggestion: 1,
        });
        expect(s.thisWeek).toBe(5);
        expect(s.avgIssuesPerReview).toBe(0.6);
        expect(s.issuesByFile).toEqual([
            { file: 'src/a.ts', count: 2 },
            { file: 'src/b.ts', count: 1 },
        ]);
        expect(s.trend).toHaveLength(7);
        expect(s.trend.at(-1)!.count).toBe(5);
    });

    it('returns detail with runs, comment states and JSON-safe ids', async () => {
        const d = await svc.getReviewById(ids.reviews[0]!, USER);
        expect(d?.summary).toBe('## latest summary');
        expect(d?.runs.map((r) => r.kind)).toEqual(['incremental', 'full']);
        expect(d?.runs[0]).not.toHaveProperty('summary');
        expect(d?.comments.map((c) => [c.title, c.state])).toEqual([
            ['f1', 'open'],
            ['f2', 'resolved'],
            ['f3', 'open'],
        ]);
        expect(d?.comments[0]?.url).toBe('https://github.com/acme/shop/pull/100#discussion_r9007199254740995');
        expect(() => JSON.stringify(d)).not.toThrow();
        expect(await svc.getReviewById(ids.reviews[0]!, OTHER)).toBeNull();
    });

    it('returns events in seq order, optionally for one run', async () => {
        const all = await svc.getReviewEvents(ids.reviews[0]!, USER);
        expect(all.map((e) => e.type)).toEqual(['REVIEW_STARTED', 'REVIEW_COMPLETED', 'REVIEW_STARTED']);
        expect(all.map((e) => e.seq)).toEqual([...all.map((e) => e.seq)].sort((a, b) => a - b));
        expect(await svc.getReviewEvents(ids.reviews[0]!, USER, ids.runs[1])).toHaveLength(1);
        expect(await svc.getReviewEvents(ids.reviews[0]!, OTHER)).toEqual([]);
    });

    it('re-index queues one sync of the default branch and refuses while it is active', async () => {
        await expect(gh.reindexRepository(OTHER, ids.repo)).rejects.toMatchObject({ status: 404 });
        const first = await gh.reindexRepository(USER, ids.repo);
        expect(first.branch).toBe('main');
        expect(added.at(-1)?.data).toMatchObject({
            kind: 'sync',
            repoId: ids.repo,
            jobId: first.jobId,
            installationId: 'it-review-api-1',
        });
        await expect(gh.reindexRepository(USER, ids.repo)).rejects.toMatchObject({ status: 409 });

        const repos = await gh.getConnectedRepositories(USER);
        expect(repos[0]?.indexing).toMatchObject({ branch: 'main', status: null, lastJob: { status: 'pending' } });

        // an abandoned job (untouched for hours) does not block
        await prisma.repoIndexingJob.update({
            where: { id: first.jobId },
            data: { updatedAt: new Date(Date.now() - 3 * 3600_000) },
        });
        await expect(gh.reindexRepository(USER, ids.repo)).resolves.toMatchObject({ branch: 'main' });
    });
});
