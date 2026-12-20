/**
 * Review pipeline against the real dev database and Redis, with GitHub and the LLM faked.
 * Skipped automatically when Postgres is not reachable (`pnpm infra` starts it).
 */
import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ReviewOutput } from '@repo/ai';
import type { Job, ReviewJobData } from '@repo/queue';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const DIFF = readFileSync(join(__dirname, '../../../../fixtures/diffs/multi-file.diff'), 'utf8');
const HEAD = 'a'.repeat(40);

// ---- fakes ---------------------------------------------------------------------------------------

const llm = vi.hoisted(() => ({ output: null as unknown, error: null as unknown, calls: 0 }));
vi.mock('@repo/ai', async (importOriginal) => {
    const real = await importOriginal<typeof import('@repo/ai')>();
    return {
        ...real,
        reviewDiff: vi.fn(async () => {
            llm.calls++;
            if (llm.error) throw llm.error;
            return { output: llm.output, usage: { inputTokens: 100, outputTokens: 50 }, model: 'fake' };
        }),
    };
});

interface GitHubState {
    diff: string;
    compare: { status: string; diff: string; files?: number } | 'missing' | null;
    contents: Record<string, string>;
    resolvedThreads: Set<string>;
    headSha: string;
    state: string;
    reviewComments: { id: number; body: string; user: { type: string } }[];
    issueComments: { id: number; body: string; user: { type: string } }[];
    calls: { method: string; params: any }[];
    nextId: number;
}
const gh = vi.hoisted(() => ({ s: null as unknown as GitHubState }));

function fakeOctokit() {
    const record = (method: string, params: any) => gh.s.calls.push({ method, params });
    const rest = {
        pulls: {
            get: async (p: any) => {
                record('pulls.get', p);
                if (p.mediaType?.format === 'diff') return { data: gh.s.diff };
                return {
                    data: {
                        title: 'Add cart',
                        body: 'adds a cart',
                        html_url: 'https://github.com/acme/shop/pull/7',
                        state: gh.s.state,
                        head: { sha: gh.s.headSha, ref: 'feature/cart' },
                        base: { sha: 'base000', ref: 'main' },
                    },
                };
            },
            listReviewComments: async () => ({ data: gh.s.reviewComments }),
            createReview: async (p: any) => {
                record('pulls.createReview', p);
                const reviewId = gh.s.nextId++;
                for (const c of p.comments) {
                    gh.s.reviewComments.push({
                        id: gh.s.nextId++,
                        body: c.body,
                        user: { type: 'Bot' },
                        reviewId,
                    } as any);
                }
                return { data: { id: reviewId } };
            },
            listCommentsForReview: async (p: any) => ({
                data: gh.s.reviewComments.filter((c: any) => c.reviewId === p.review_id),
            }),
            createReviewComment: async (p: any) => {
                record('pulls.createReviewComment', p);
                return { data: { id: gh.s.nextId++ } };
            },
        },
        repos: {
            compareCommitsWithBasehead: async (p: any) => {
                record('repos.compare', p);
                const c = gh.s.compare;
                if (!c || c === 'missing') throw Object.assign(new Error('Not Found'), { status: 404 });
                if (p.mediaType?.format === 'diff') return { data: c.diff };
                return { data: { status: c.status, files: Array.from({ length: c.files ?? 1 }) } };
            },
            getContent: async (p: any) => {
                record('repos.getContent', p);
                const content = gh.s.contents[p.path];
                if (content === undefined) throw Object.assign(new Error('Not Found'), { status: 404 });
                return { data: content };
            },
        },
        checks: {
            create: async (p: any) => {
                record('checks.create', p);
                return { data: { id: 555 } };
            },
            update: async (p: any) => {
                record('checks.update', p);
                return { data: {} };
            },
        },
        issues: {
            listComments: async () => ({ data: gh.s.issueComments }),
            createComment: async (p: any) => {
                record('issues.createComment', p);
                const c = { id: gh.s.nextId++, body: p.body, user: { type: 'Bot' } };
                gh.s.issueComments.push(c);
                return { data: c };
            },
            updateComment: async (p: any) => {
                record('issues.updateComment', p);
                const c = gh.s.issueComments.find((x) => x.id === p.comment_id);
                if (!c) throw Object.assign(new Error('Not Found'), { status: 404 });
                c.body = p.body;
                return { data: c };
            },
        },
    };
    const graphql = async (query: string, vars: any) => {
        record('graphql', {
            query:
                query.trim().split(/[\s({]/)[0] === 'mutation'
                    ? query.match(/(un)?resolveReviewThread/)?.[0]
                    : 'threads',
            ...vars,
        });
        if (query.includes('unresolveReviewThread')) gh.s.resolvedThreads.delete(vars.id);
        else if (query.includes('resolveReviewThread')) gh.s.resolvedThreads.add(vars.id);
        else {
            return {
                repository: {
                    pullRequest: {
                        reviewThreads: {
                            pageInfo: { hasNextPage: false, endCursor: null },
                            nodes: gh.s.reviewComments.map((c) => ({
                                id: `T${c.id}`,
                                isResolved: gh.s.resolvedThreads.has(`T${c.id}`),
                                comments: { nodes: [{ databaseId: c.id }] },
                            })),
                        },
                    },
                },
            };
        }
        return {};
    };
    return { rest, graphql, paginate: async (fn: any, params: any) => (await fn(params)).data };
}

vi.mock('../github/app-client.js', () => ({
    getInstallationOctokit: async () => fakeOctokit(),
    getBotLogin: async () => 'reviewpilot[bot]',
}));
vi.mock('../context/retrieve.js', () => ({
    getContext: async () => ({ snippets: [], skippedReason: 'Codebase context is turned off.' }),
}));

// ---- setup ---------------------------------------------------------------------------------------

const { default: prisma } = await import('@repo/db');
const { runReview } = await import('./run-review.js');

const dbUp = await prisma.$queryRaw`select 1`.then(
    () => true,
    () => false,
);

const ids = { user: 'it-user-review-worker', installation: '', repository: '' };

const output = (over: Partial<ReviewOutput> = {}): ReviewOutput => ({
    summary: 'Adds cart helpers.',
    walkthrough: [{ path: 'src/cart.ts', change: 'adds pricing' }],
    issues: [
        {
            path: 'src/cart.ts',
            line: 120, // wrong on purpose: must snap to 24
            quote: "db.query(`DELETE FROM cart WHERE id = '${cartId}'`)",
            severity: 'critical',
            category: 'security',
            title: 'SQL injection in clear()',
            explanation: 'cartId is interpolated into SQL.',
            suggestedFix: "db.query('DELETE FROM cart WHERE id = $1', [cartId])",
        },
        {
            path: 'src/cart.ts',
            line: 7,
            quote: 'const total = price * qty;',
            severity: 'warning',
            category: 'bug',
            title: 'total is never used',
            explanation: 'Computed but not returned.',
        },
        {
            path: 'src/unrelated.ts',
            line: 3,
            quote: 'x',
            severity: 'suggestion',
            category: 'style',
            title: 'Not in diff',
            explanation: 'Goes to the summary.',
        },
    ],
    ...over,
});

const job = (over: Partial<Job<ReviewJobData>> = {}, data: Partial<ReviewJobData> = {}) =>
    ({
        id: 'test-job',
        attemptsMade: 0,
        opts: { attempts: 5 },
        data: {
            repositoryId: ids.repository,
            owner: 'acme',
            repo: 'shop',
            prNumber: 7,
            headSha: HEAD,
            installationId: '1',
            trigger: 'opened',
            ...data,
        },
        ...over,
    }) as unknown as Job<ReviewJobData>;

const calls = (method: string) => gh.s.calls.filter((c) => c.method === method);

describe.skipIf(!dbUp)('runReview (integration)', { timeout: 30_000 }, () => {
    beforeAll(async () => {
        await prisma.user.deleteMany({ where: { id: ids.user } });
        await prisma.user.create({ data: { id: ids.user, name: 'IT', email: 'it-review-worker@example.com' } });
        const inst = await prisma.installation.create({
            data: { installationId: 'it-1', accountLogin: 'acme', accountType: 'Organization', userId: ids.user },
        });
        ids.installation = inst.id;
        const repo = await prisma.repository.create({
            data: {
                githubId: 'it-repo-1',
                name: 'shop',
                owner: 'acme',
                fullName: 'acme/shop',
                url: 'https://github.com/acme/shop',
                userId: ids.user,
                installationId: inst.id,
            },
        });
        ids.repository = repo.id;
    });

    afterAll(async () => {
        await prisma.user.deleteMany({ where: { id: ids.user } }); // cascades to everything above
        await prisma.$disconnect();
    });

    beforeEach(async () => {
        await prisma.review.deleteMany({ where: { repositoryId: ids.repository } });
        gh.s = {
            diff: DIFF,
            compare: null,
            contents: {},
            resolvedThreads: new Set(),
            headSha: HEAD,
            state: 'open',
            reviewComments: [],
            issueComments: [],
            calls: [],
            nextId: 1000,
        };
        llm.output = output();
        llm.error = null;
        llm.calls = 0;
    });

    it('posts one review on validated lines, a sticky summary and a finished check run', async () => {
        const result = await runReview(job());
        expect(result.status).toBe('completed');

        const [review] = calls('pulls.createReview');
        expect(calls('pulls.createReview')).toHaveLength(1);
        expect(review!.params.commit_id).toBe(HEAD);
        expect(review!.params.comments.map((c: any) => [c.path, c.line, c.side])).toEqual([
            ['src/cart.ts', 24, 'RIGHT'],
            ['src/cart.ts', 7, 'RIGHT'],
        ]);

        const summary = calls('issues.createComment')[0]!.params.body as string;
        expect(summary).toContain('<!-- reviewpilot:summary -->');
        expect(summary).toContain('Not in diff'); // out-of-diff issue lands in "Other observations"
        expect(summary).toContain('`pnpm-lock.yaml`: lockfile');

        const final = calls('checks.update').at(-1)!.params;
        expect(final).toMatchObject({ status: 'completed', conclusion: 'failure' });
        expect(final.output.annotations.map((a: any) => a.start_line)).toEqual([24, 7]);

        const run = await prisma.reviewRun.findFirstOrThrow({
            where: { headSha: HEAD, review: { repositoryId: ids.repository } },
        });
        expect(run.status).toBe('completed');
        expect(run.checkRunId).toBe(555n);
        const comments = await prisma.reviewComment.findMany({ where: { runId: run.id } });
        expect(comments).toHaveLength(2);
        expect(comments.every((c) => c.githubCommentId !== null)).toBe(true);
        const events = await prisma.reviewEvent.findMany({ where: { runId: run.id }, orderBy: { seq: 'asc' } });
        expect(events[0]!.type).toBe('REVIEW_STARTED');
        expect(events.at(-1)!.type).toBe('REVIEW_COMPLETED');
    });

    it('a duplicate job for a finished run does nothing', async () => {
        await runReview(job());
        const before = gh.s.calls.length;
        expect((await runReview(job())).status).toBe('completed');
        expect(gh.s.calls.length).toBe(before);
    });

    it('a full re-review does not repeat comments already on GitHub and updates the summary in place', async () => {
        await runReview(job());
        gh.s.headSha = 'b'.repeat(40);
        gh.s.compare = { status: 'diverged', diff: '' }; // force-push: full review of the same code
        await runReview(job({}, { headSha: 'b'.repeat(40), trigger: 'synchronize' }));
        expect(calls('pulls.createReview')).toHaveLength(1); // second run found both fingerprints on GitHub
        expect(calls('issues.createComment')).toHaveLength(1);
        expect(calls('issues.updateComment')).toHaveLength(1);
    });

    it('retries a transient LLM failure, then fails cleanly on the last attempt', async () => {
        llm.error = Object.assign(new Error('Resource exhausted'), { statusCode: 429, isRetryable: true });

        await expect(runReview(job({ attemptsMade: 0 }))).rejects.toThrow('Resource exhausted');
        let run = await prisma.reviewRun.findFirstOrThrow({
            where: { headSha: HEAD, review: { repositoryId: ids.repository } },
        });
        expect(run.status).toBe('queued');
        expect(calls('checks.update').filter((c) => c.params.status === 'completed')).toHaveLength(0);

        await expect(runReview(job({ attemptsMade: 4 }))).rejects.toThrow('Resource exhausted');
        run = await prisma.reviewRun.findFirstOrThrow({ where: { id: run.id } });
        expect(run.status).toBe('failed');
        expect(run.error).toContain('Resource exhausted');
        expect(calls('checks.create')).toHaveLength(1); // the retry reused the check run
        const final = calls('checks.update').at(-1)!.params;
        expect(final).toMatchObject({ status: 'completed', conclusion: 'failure' });
        expect(final.output.title).toBe('ReviewPilot could not complete the review');
        const review = await prisma.review.findFirstOrThrow({ where: { repositoryId: ids.repository } });
        expect(review.status).toBe('failed');
    });

    it('stops as superseded when the PR head moved', async () => {
        gh.s.headSha = 'c'.repeat(40);
        expect((await runReview(job())).status).toBe('superseded');
        expect(llm.calls).toBe(0);
        const run = await prisma.reviewRun.findFirstOrThrow({
            where: { headSha: HEAD, review: { repositoryId: ids.repository } },
        });
        expect(run.status).toBe('superseded');
    });

    it('fails without retrying when the PR is closed', async () => {
        gh.s.state = 'closed';
        await expect(runReview(job())).rejects.toThrow('closed');
        const run = await prisma.reviewRun.findFirstOrThrow({
            where: { headSha: HEAD, review: { repositoryId: ids.repository } },
        });
        expect(run.status).toBe('failed');
    });

    it('a PR with nothing reviewable completes successfully without calling the LLM', async () => {
        gh.s.diff =
            'diff --git a/pnpm-lock.yaml b/pnpm-lock.yaml\n--- a/pnpm-lock.yaml\n+++ b/pnpm-lock.yaml\n@@ -1 +1 @@\n-a\n+b\n';
        expect((await runReview(job())).status).toBe('completed');
        expect(llm.calls).toBe(0);
        expect(calls('pulls.createReview')).toHaveLength(0);
        expect(calls('checks.update').at(-1)!.params).toMatchObject({ status: 'completed', conclusion: 'success' });
    });

    // ---- Phase 6: repository config (.reviewpilot.yml) -------------------------------------------------

    it('a repo that turns reviews off gets a skipped check run and no comments', async () => {
        gh.s.contents['.reviewpilot.yml'] = 'enabled: false\n';
        expect((await runReview(job())).status).toBe('completed');
        expect(llm.calls).toBe(0);
        expect(calls('pulls.createReview')).toHaveLength(0);
        expect(calls('issues.createComment')).toHaveLength(0);
        expect(calls('checks.update').at(-1)!.params).toMatchObject({ conclusion: 'skipped' });
        // read from the base branch, not the PR head
        expect(calls('repos.getContent')[0]!.params).toMatchObject({ path: '.reviewpilot.yml', ref: 'base000' });
    });

    it('applies ignore globs and passes repo instructions to the model', async () => {
        gh.s.contents['.reviewpilot.yml'] = [
            'ignore: ["src/new-file.ts"]',
            'instructions: Prefer parameterized SQL.',
            'path_instructions:',
            '  - path: "src/cart.ts"',
            '    instructions: Cart totals are integers in cents.',
            '  - path: "docs/**"',
            '    instructions: never shown',
        ].join('\n');
        const { reviewDiff } = await import('@repo/ai');
        vi.mocked(reviewDiff).mockClear();
        expect((await runReview(job())).status).toBe('completed');
        const input = vi.mocked(reviewDiff).mock.calls[0]![0];
        expect(input.instructions).toEqual([
            'Prefer parameterized SQL.',
            'For src/cart.ts (src/cart.ts): Cart totals are integers in cents.',
        ]);
        expect(input.numberedDiff).not.toContain('src/new-file.ts');
        const summary = calls('issues.createComment')[0]!.params.body as string;
        expect(summary).toContain('`src/new-file.ts`: ignored by configuration');
    });

    it('an invalid config falls back to the defaults and says so in the summary', async () => {
        gh.s.contents['.reviewpilot.yml'] = 'enabled: maybe\n';
        expect((await runReview(job())).status).toBe('completed');
        expect(llm.calls).toBe(1);
        const summary = calls('issues.createComment')[0]!.params.body as string;
        expect(summary).toContain('.reviewpilot.yml was ignored: enabled:');
    });

    // ---- Phase 3: incremental reviews and comment lifecycle ------------------------------------------

    const B = 'b'.repeat(40);
    const OLD_CLEAR = "+export const clear = (cartId: string) => db.query(`DELETE FROM cart WHERE id = '${cartId}'`);";
    const NEW_CLEAR = "export const clear = (cartId: string) => db.query('DELETE FROM cart WHERE id = $1', [cartId]);";
    const COUNT = 'export const count = (cartId: string) => db.count(cartId) as any;';
    const PR_DIFF_B = DIFF.replace('@@ -20,4 +21,6 @@', '@@ -20,4 +21,7 @@').replace(
        OLD_CLEAR,
        `+${NEW_CLEAR}\n+${COUNT}`,
    );
    const PUSH_DIFF = [
        'diff --git a/src/cart.ts b/src/cart.ts',
        '--- a/src/cart.ts',
        '+++ b/src/cart.ts',
        '@@ -22,5 +22,6 @@ export async function removeItem(cartId: string, sku: string) {',
        ' }',
        ' ',
        OLD_CLEAR.replace(/^\+/, '-'),
        `+${NEW_CLEAR}`,
        `+${COUNT}`,
        ' ',
        ' // end of file',
    ].join('\n');
    const CART_AT_B = [
        "import { db } from './db';",
        "import { logger } from './logger';",
        '',
        'export async function addItem(cartId: string, sku: string, qty: number) {',
        "    logger.info({ sku }, 'adding');",
        '    const price = await db.price(sku);',
        '    const total = price * qty;',
        '    return db.insert({ cartId, sku, qty });',
        '}',
        NEW_CLEAR,
        COUNT,
    ].join('\n');

    async function pushB(compare: GitHubState['compare']) {
        await runReview(job());
        gh.s.headSha = B;
        gh.s.diff = PR_DIFF_B;
        gh.s.compare = compare;
        gh.s.contents = { 'src/cart.ts': CART_AT_B };
        llm.output = output({
            summary: 'Parameterizes clear() and adds count().',
            walkthrough: [{ path: 'src/cart.ts', change: 'fixes SQL, adds count' }],
            issues: [
                {
                    path: 'src/cart.ts',
                    line: 25,
                    quote: COUNT,
                    severity: 'warning',
                    category: 'maintainability',
                    title: 'Avoid any',
                    explanation: 'The cast hides type errors.',
                },
            ],
        });
        const { reviewDiff } = await import('@repo/ai');
        vi.mocked(reviewDiff).mockClear();
        const result = await runReview(job({}, { headSha: B, trigger: 'synchronize' }));
        return { result, prompt: vi.mocked(reviewDiff).mock.calls[0]?.[0]?.numberedDiff ?? '' };
    }

    it('push 2 reviews only the new changes, resolves the fixed thread and posts only the new issue', async () => {
        const { result, prompt } = await pushB({ status: 'ahead', diff: PUSH_DIFF });
        expect(result.status).toBe('completed');

        // only the push was sent to the model
        expect(prompt).toContain(COUNT);
        expect(prompt).not.toContain('src/new-file.ts');
        expect(prompt).not.toContain('const total');

        const reviews = calls('pulls.createReview');
        expect(reviews).toHaveLength(2);
        expect(reviews[1]!.params.comments.map((c: any) => [c.path, c.line])).toEqual([['src/cart.ts', 25]]);

        const run = await prisma.reviewRun.findFirstOrThrow({
            where: { headSha: B, review: { repositoryId: ids.repository } },
        });
        expect(run).toMatchObject({ kind: 'incremental', baseSha: HEAD, status: 'completed' });

        const comments = await prisma.reviewComment.findMany({
            where: { review: { repositoryId: ids.repository } },
            orderBy: { createdAt: 'asc' },
        });
        const byTitle = Object.fromEntries(comments.map((c) => [c.title, c]));
        expect(byTitle['SQL injection in clear()']).toMatchObject({ state: 'resolved', resolvedInRunId: run.id });
        expect(byTitle['total is never used']!.state).toBe('open');
        expect(byTitle['Avoid any']!.state).toBe('open');

        // the SQL injection thread was resolved on GitHub, nothing else
        const resolved = calls('graphql').filter((c) => c.params.query === 'resolveReviewThread');
        expect(resolved.map((c) => c.params.id)).toEqual([`T${byTitle['SQL injection in clear()']!.githubCommentId}`]);

        // summary updated in place with the incremental section and cumulative totals
        expect(calls('issues.createComment')).toHaveLength(1);
        const summary = calls('issues.updateComment').at(-1)!.params.body as string;
        expect(summary).toContain(`### Changes since last review (\`aaaaaaa\` → \`bbbbbbb\`)`);
        expect(summary).toContain('This push: **1 new issue**, **1 resolved**');
        expect(summary).toContain('| 0 | 2 | 0 | 1 |');

        // the check reflects the whole PR: two open warnings, no critical left
        expect(calls('checks.update').at(-1)!.params.conclusion).toBe('neutral');
    });

    it('falls back to a full review after a force-push', async () => {
        const { prompt } = await pushB({ status: 'diverged', diff: '' });
        const run = await prisma.reviewRun.findFirstOrThrow({
            where: { headSha: B, review: { repositoryId: ids.repository } },
        });
        expect(run.kind).toBe('full');
        expect(prompt).toContain('src/new-file.ts');
        expect(calls('issues.updateComment').at(-1)!.params.body).toContain(
            '> Full review: the branch history was rewritten',
        );
    });

    it('falls back to a full review when the old commit is gone', async () => {
        await pushB('missing');
        const run = await prisma.reviewRun.findFirstOrThrow({
            where: { headSha: B, review: { repositoryId: ids.repository } },
        });
        expect(run.kind).toBe('full');
        expect(calls('issues.updateComment').at(-1)!.params.body).toContain('no longer exists (force-push)');
    });

    it('a resolved issue that comes back reopens its thread instead of posting a duplicate', async () => {
        await pushB({ status: 'ahead', diff: PUSH_DIFF });
        const sql = await prisma.reviewComment.findFirstOrThrow({
            where: { title: 'SQL injection in clear()', review: { repositoryId: ids.repository } },
        });
        expect(sql.state).toBe('resolved');

        // push 3 (force-push back to the vulnerable code, full review re-reports it)
        gh.s.headSha = 'c'.repeat(40);
        gh.s.diff = DIFF;
        gh.s.compare = { status: 'diverged', diff: '' };
        llm.output = output();
        await runReview(job({}, { headSha: 'c'.repeat(40), trigger: 'synchronize' }));

        expect(
            calls('graphql')
                .filter((c) => c.params.query === 'unresolveReviewThread')
                .map((c) => c.params.id),
        ).toEqual([`T${sql.githubCommentId}`]);
        const after = await prisma.reviewComment.findUniqueOrThrow({ where: { id: sql.id } });
        expect(after).toMatchObject({ state: 'open', resolvedInRunId: null });
        expect(calls('pulls.createReview')).toHaveLength(2); // no third review: everything was already on GitHub
    });
});
