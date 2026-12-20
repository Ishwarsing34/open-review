import { randomUUID } from 'node:crypto';
import { EMBEDDING_BATCH } from '@repo/ai';
import prisma from '@repo/db';
import { logger } from '@repo/logger';
import { describeError } from '@repo/queue';
import { type Chunk, chunkFile } from './chunk.js';
import { skipReason } from './filter.js';
import { planSync, type TreeFile } from './plan.js';
import { type ChunkVector, type VectorStore, vectorId } from './vectors.js';

export interface SyncDeps {
    fetchTree(branch: string): Promise<{ commitSha: string; files: TreeFile[] }>;
    fetchBlob(sha: string): Promise<string>;
    /** Embeds one batch (≤ EMBEDDING_BATCH texts); rate limiting is the caller's job. */
    embed(texts: string[]): Promise<number[][]>;
    vectors: VectorStore;
}

export interface SyncTarget {
    repoId: string;
    branchId: string;
    branchName: string;
}

export interface SyncResult {
    commitSha: string;
    indexed: number;
    removed: number;
    unchanged: number;
    skipped: number;
    failed: { path: string; error: string }[];
    chunks: number;
}

/** Thrown when some files failed; they are marked `failed` and the job should be retried. */
export class PartialSyncError extends Error {
    override name = 'PartialSyncError';
    constructor(
        readonly result: SyncResult,
        readonly cause: unknown,
    ) {
        super(`${result.failed.length} files failed to index: ${describeError(cause)}`);
    }
}

const BLOB_CONCURRENCY = 8;
/** Files whose blobs are fetched before their chunks are embedded together. */
const FILES_PER_GROUP = 25;

interface Prepared {
    file: TreeFile;
    fileId: string;
    chunks: Chunk[];
}

/**
 * Brings the vector index of one branch in line with its git tree:
 * 1. list the tree (2 API calls) and diff it with IndexedFile by blob SHA, so unchanged files cost nothing;
 * 2. delete records and vectors of files that vanished (deleted, renamed, now excluded);
 * 3. fetch, chunk and embed changed files in batches; a file becomes `indexed` (with its hash) only after its
 *    vectors are stored. Failed files are marked `failed` and a PartialSyncError is thrown so the job retries;
 *    the retry only redoes those files.
 */
export async function syncBranch(target: SyncTarget, deps: SyncDeps): Promise<SyncResult> {
    const { repoId, branchId } = target;
    const tree = await deps.fetchTree(target.branchName);
    const wanted = tree.files.filter((f) => !skipReason(f.path, f.size));
    const known = await prisma.indexedFile.findMany({
        where: { repositoryId: repoId, branchId },
        select: { id: true, path: true, hash: true, status: true },
    });
    const plan = planSync(wanted, known);
    const result: SyncResult = {
        commitSha: tree.commitSha,
        indexed: 0,
        removed: 0,
        unchanged: plan.unchanged,
        skipped: tree.files.length - wanted.length,
        failed: [],
        chunks: 0,
    };

    for (const gone of plan.remove) {
        await deps.vectors.deleteFile(repoId, gone.id);
        await prisma.indexedFile.delete({ where: { id: gone.id } }); // cascades to FileChunk
        result.removed++;
    }

    let lastError: unknown;
    const fail = async (fileId: string, path: string, error: unknown) => {
        lastError = error;
        const message = describeError(error);
        result.failed.push({ path, error: message });
        await prisma.indexedFile.update({ where: { id: fileId }, data: { status: 'failed', error: message } });
    };

    for (let g = 0; g < plan.index.length; g += FILES_PER_GROUP) {
        const group = plan.index.slice(g, g + FILES_PER_GROUP);
        const prepared: Prepared[] = [];

        // fetch + chunk (bounded concurrency)
        let next = 0;
        await Promise.all(
            Array.from({ length: Math.min(BLOB_CONCURRENCY, group.length) }, async () => {
                while (next < group.length) {
                    const file = group[next++] as TreeFile;
                    const record = await prisma.indexedFile.upsert({
                        where: { repositoryId_branchId_path: { repositoryId: repoId, branchId, path: file.path } },
                        create: {
                            repositoryId: repoId,
                            branchId,
                            path: file.path,
                            hash: '',
                            status: 'pending',
                            size: file.size ?? null,
                        },
                        update: { status: 'pending', size: file.size ?? null },
                    });
                    try {
                        const content = await deps.fetchBlob(file.sha);
                        prepared.push({ file, fileId: record.id, chunks: chunkFile(content) });
                    } catch (error) {
                        await fail(record.id, file.path, error);
                    }
                }
            }),
        );

        // embed every chunk of the group, EMBEDDING_BATCH at a time
        const all = prepared.flatMap((p) => p.chunks.map((chunk) => ({ p, chunk })));
        const embeddings: number[][] = [];
        try {
            for (let i = 0; i < all.length; i += EMBEDDING_BATCH) {
                embeddings.push(
                    ...(await deps.embed(
                        all.slice(i, i + EMBEDDING_BATCH).map((x) => `${x.p.file.path}\n${x.chunk.content}`),
                    )),
                );
            }
        } catch (error) {
            logger.warn(
                { repoId, files: prepared.length, err: describeError(error) },
                'Embedding failed for a group of files',
            );
            for (const p of prepared) await fail(p.fileId, p.file.path, error);
            continue;
        }

        // store, file by file
        let offset = 0;
        for (const p of prepared) {
            const vectorsOfFile = embeddings.slice(offset, offset + p.chunks.length);
            offset += p.chunks.length;
            try {
                await storeFile(repoId, branchId, p, vectorsOfFile, deps.vectors);
                result.indexed++;
                result.chunks += p.chunks.length;
            } catch (error) {
                await fail(p.fileId, p.file.path, error);
            }
        }
    }

    if (result.failed.length) throw new PartialSyncError(result, lastError);
    return result;
}

async function storeFile(repoId: string, branchId: string, p: Prepared, embeddings: number[][], vectors: VectorStore) {
    const rows = p.chunks.map((c) => ({
        id: randomUUID(),
        fileId: p.fileId,
        chunkIndex: c.index,
        content: c.content,
        startLine: c.startLine,
        endLine: c.endLine,
    }));
    const records: ChunkVector[] = rows.map((row, i) => ({
        id: vectorId(p.fileId, row.chunkIndex),
        values: embeddings[i] as number[],
        metadata: {
            repoId,
            branchId,
            path: p.file.path,
            startLine: row.startLine,
            endLine: row.endLine,
            chunkId: row.id,
        },
    }));

    // Old vectors go first, so a shorter new version leaves no stale chunks behind.
    await vectors.deleteFile(repoId, p.fileId);
    await prisma.$transaction([
        prisma.fileChunk.deleteMany({ where: { fileId: p.fileId } }),
        prisma.fileChunk.createMany({ data: rows }),
    ]);
    if (records.length) await vectors.upsert(repoId, records);
    await prisma.indexedFile.update({
        where: { id: p.fileId },
        data: { status: 'indexed', hash: p.file.sha, error: null, lastIndexedAt: new Date() },
    });
}
