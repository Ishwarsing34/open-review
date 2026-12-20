/** syncBranch against the real dev database with GitHub, embeddings and Pinecone faked. */
import 'dotenv/config';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { TreeFile } from './plan.js';
import { PartialSyncError, type SyncDeps, syncBranch } from './sync.js';
import type { ChunkVector, VectorStore } from './vectors.js';

const { default: prisma } = await import('@repo/db');
const dbUp = await prisma.$queryRaw`select 1`.then(
    () => true,
    () => false,
);

const ids = { user: 'it-user-indexer', repo: '', branch: '' };

function fakes(tree: TreeFile[], blobs: Record<string, string>) {
    const store = new Map<string, ChunkVector>();
    const calls = { blobs: [] as string[], embedded: [] as string[], embedCalls: 0, deletedFiles: [] as string[] };
    let failEmbed: Error | null = null;
    const vectors: VectorStore = {
        upsert: async (_repo, v) => {
            for (const r of v) store.set(r.id, r);
        },
        deleteFile: async (_repo, fileId) => {
            calls.deletedFiles.push(fileId);
            for (const id of [...store.keys()]) if (id.startsWith(`${fileId}#`)) store.delete(id);
        },
        purgeRepo: async () => store.clear(),
    };
    const deps: SyncDeps = {
        fetchTree: async () => ({ commitSha: 'c0ffee', files: tree }),
        fetchBlob: async (sha) => {
            calls.blobs.push(sha);
            const content = blobs[sha];
            if (content === undefined) throw Object.assign(new Error('Not Found'), { status: 404 });
            return content;
        },
        embed: async (texts) => {
            calls.embedCalls++;
            if (failEmbed) throw failEmbed;
            calls.embedded.push(...texts.map((t) => t.split('\n')[0] as string));
            return texts.map(() => [0.1, 0.2, 0.3]);
        },
        vectors,
    };
    return { deps, store, calls, setFailure: (e: Error | null) => (failEmbed = e) };
}

const lines = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `${tag} ${i}`).join('\n');

describe.skipIf(!dbUp)('syncBranch (integration)', () => {
    beforeAll(async () => {
        await prisma.user.deleteMany({ where: { id: ids.user } });
        await prisma.user.create({ data: { id: ids.user, name: 'IT', email: 'it-indexer@example.com' } });
        const inst = await prisma.installation.create({
            data: { installationId: 'it-idx-1', accountLogin: 'acme', accountType: 'User', userId: ids.user },
        });
        const repo = await prisma.repository.create({
            data: {
                githubId: 'it-idx-repo',
                name: 'shop',
                owner: 'acme',
                fullName: 'acme/shop',
                url: 'https://github.com/acme/shop',
                userId: ids.user,
                installationId: inst.id,
            },
        });
        ids.repo = repo.id;
    });
    afterAll(async () => {
        await prisma.user.deleteMany({ where: { id: ids.user } });
        await prisma.$disconnect();
    });
    beforeEach(async () => {
        await prisma.repositoryBranch.deleteMany({ where: { repositoryId: ids.repo } });
        const b = await prisma.repositoryBranch.create({
            data: { repositoryId: ids.repo, name: 'main', latestCommitSha: '', isDefault: true },
        });
        ids.branch = b.id;
    });

    const target = () => ({ repoId: ids.repo, branchId: ids.branch, branchName: 'main' });

    it('indexes new files, then only what changed', async () => {
        const v1 = fakes(
            [
                { path: 'src/a.ts', sha: 'a1', size: 10 },
                { path: 'src/b.ts', sha: 'b1', size: 10 },
                { path: 'pnpm-lock.yaml', sha: 'l1', size: 10 },
            ],
            { a1: lines(130, 'a'), b1: 'export const b = 1;\n' },
        );
        const r1 = await syncBranch(target(), v1.deps);
        expect(r1).toMatchObject({ indexed: 2, removed: 0, unchanged: 0, skipped: 1, chunks: 3, failed: [] });
        expect(v1.calls.embedCalls).toBe(1); // both files' chunks in one batch

        const files = await prisma.indexedFile.findMany({ where: { branchId: ids.branch }, include: { chunks: true } });
        const a = files.find((f) => f.path === 'src/a.ts')!;
        expect(a).toMatchObject({ status: 'indexed', hash: 'a1' });
        expect(a.chunks.map((c) => [c.chunkIndex, c.startLine, c.endLine]).sort()).toEqual([
            [0, 1, 120],
            [1, 101, 130],
        ]);
        const vec = v1.store.get(`${a.id}#1`)!;
        expect(vec.metadata).toEqual({
            repoId: ids.repo,
            branchId: ids.branch,
            path: 'src/a.ts',
            startLine: 101,
            endLine: 130,
            chunkId: a.chunks.find((c) => c.chunkIndex === 1)!.id,
        });
        expect(JSON.stringify(vec.metadata).length).toBeLessThan(400); // no chunk text in Pinecone

        // push: a.ts shrinks, b.ts deleted, c.ts added
        const v2 = fakes(
            [
                { path: 'src/a.ts', sha: 'a2', size: 10 },
                { path: 'src/c.ts', sha: 'c1', size: 10 },
            ],
            { a2: 'export const a = 2;', c1: 'export const c = 3;' },
        );
        for (const [k, rec] of v1.store) v2.store.set(k, rec);
        const r2 = await syncBranch(target(), v2.deps);
        expect(r2).toMatchObject({ indexed: 2, removed: 1, unchanged: 0 });
        expect(v2.calls.blobs.sort()).toEqual(['a2', 'c1']);
        expect([...v2.store.keys()].filter((k) => k.startsWith(a.id))).toEqual([`${a.id}#0`]); // stale chunk #1 gone
        expect(await prisma.indexedFile.count({ where: { branchId: ids.branch, path: 'src/b.ts' } })).toBe(0);

        // nothing changed: no downloads, no embeddings
        const v3 = fakes(
            [
                { path: 'src/a.ts', sha: 'a2', size: 10 },
                { path: 'src/c.ts', sha: 'c1', size: 10 },
            ],
            {},
        );
        const r3 = await syncBranch(target(), v3.deps);
        expect(r3).toMatchObject({ indexed: 0, unchanged: 2 });
        expect(v3.calls.blobs).toEqual([]);
        expect(v3.calls.embedCalls).toBe(0);
    });

    it('a forced embedding failure leaves files failed, and the retry redoes only them', async () => {
        const tree = [
            { path: 'src/x.ts', sha: 'x1', size: 10 },
            { path: 'src/y.ts', sha: 'y1', size: 10 },
        ];
        const f = fakes(tree, { x1: 'x', y1: 'y' });
        f.setFailure(Object.assign(new Error('Resource exhausted'), { statusCode: 429 }));

        const error = await syncBranch(target(), f.deps).catch((e) => e);
        expect(error).toBeInstanceOf(PartialSyncError);
        expect((error as PartialSyncError).result.failed.map((x) => x.path).sort()).toEqual(['src/x.ts', 'src/y.ts']);
        const rows = await prisma.indexedFile.findMany({ where: { branchId: ids.branch } });
        expect(rows.map((r) => [r.status, r.hash])).toEqual([
            ['failed', ''],
            ['failed', ''],
        ]);
        expect(rows[0]!.error).toContain('Resource exhausted');

        f.setFailure(null);
        const retry = await syncBranch(target(), f.deps);
        expect(retry).toMatchObject({ indexed: 2, failed: [] });
        expect(
            (await prisma.indexedFile.findMany({ where: { branchId: ids.branch } })).every(
                (r) => r.status === 'indexed',
            ),
        ).toBe(true);
    });

    it('a missing blob fails only that file', async () => {
        const f = fakes(
            [
                { path: 'ok.ts', sha: 'o1', size: 10 },
                { path: 'gone.ts', sha: 'missing', size: 10 },
            ],
            { o1: 'ok' },
        );
        const error = (await syncBranch(target(), f.deps).catch((e) => e)) as PartialSyncError;
        expect(error.result.indexed).toBe(1);
        expect(error.result.failed.map((x) => x.path)).toEqual(['gone.ts']);
    });
});
