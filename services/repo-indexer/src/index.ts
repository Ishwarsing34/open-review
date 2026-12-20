import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { embedTexts } from '@repo/ai';
import prisma from '@repo/db';
import { logger } from '@repo/logger';
import {
    createWorker,
    DelayedError,
    describeError,
    type IndexJobData,
    isRetryable,
    type Job,
    QUEUES,
    retryAfterMs,
    UnrecoverableError,
} from '@repo/queue';
import { createRateLimiter, redis } from '@repo/redis';
import { fetchBlob, fetchTree, getOctokit } from './sync/github.js';
import { PartialSyncError, type SyncResult, syncBranch } from './sync/sync.js';
import { createPineconeStore, type VectorStore } from './sync/vectors.js';

const CONCURRENCY = Number(process.env.INDEXER_CONCURRENCY ?? 2);
/** Gemini embedding requests per minute, shared by every indexer and review worker. */
const EMBED_RPM = Number(process.env.EMBED_RPM ?? 60);
const LOCK_TTL_MS = 30 * 60 * 1000;
/** Longest we park a job waiting for a provider quota to reset (Gemini's daily limits reset within 24 h). */
const MAX_QUOTA_WAIT_MS = 25 * 60 * 60 * 1000;

export const embedLimiter = createRateLimiter(redis, 'gemini-embed', EMBED_RPM);

let store: VectorStore | undefined;
const vectors = () => {
    store ??= createPineconeStore();
    return store;
};

async function event(jobId: string, type: string, status: string, message: string, details?: unknown) {
    await prisma.indexingEvent
        .create({ data: { jobId, type, status, message, ...(details ? { details: JSON.stringify(details) } : {}) } })
        .catch(() => undefined);
}

/** One sync per branch at a time: a second job for the same branch waits instead of racing. */
async function withBranchLock<T>(job: Job, token: string | undefined, branchId: string, fn: () => Promise<T>) {
    const key = `lock:index:${branchId}`;
    const owner = randomUUID();
    if ((await redis.set(key, owner, 'PX', LOCK_TTL_MS, 'NX')) !== 'OK') {
        if (!token) throw new Error('Branch is being indexed by another job');
        await job.moveToDelayed(Date.now() + 30_000, token);
        throw new DelayedError();
    }
    try {
        return await fn();
    } finally {
        // release only our own lock
        await redis.eval(
            "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end return 0",
            1,
            key,
            owner,
        );
    }
}

async function runSync(job: Job<IndexJobData>, token: string | undefined) {
    const data = job.data as Extract<IndexJobData, { kind: 'sync' }>;
    const branch = await prisma.repositoryBranch.findUnique({ where: { id: data.branchId } });
    if (!branch) throw new UnrecoverableError('Branch no longer exists');
    const wasIndexed = branch.indexingStatus === 'indexed';

    return withBranchLock(job, token, data.branchId, async () => {
        await prisma.repoIndexingJob.update({
            where: { id: data.jobId },
            data: { status: 'processing', lastAttemptAt: new Date(), retryCount: job.attemptsMade },
        });
        // A re-index keeps serving the old (still useful) index; only a first index shows "indexing".
        if (!wasIndexed)
            await prisma.repositoryBranch.update({ where: { id: branch.id }, data: { indexingStatus: 'indexing' } });
        await event(
            data.jobId,
            'JOB_STARTED',
            'success',
            `Indexing ${data.owner}/${data.repo}@${branch.name} (attempt ${job.attemptsMade + 1})`,
        );

        const octokit = await getOctokit(data.installationId, data.repoId);
        const started = Date.now();
        try {
            const result = await syncBranch(
                { repoId: data.repoId, branchId: branch.id, branchName: branch.name },
                {
                    fetchTree: (name) => fetchTree(octokit, data.owner, data.repo, name),
                    fetchBlob: (sha) => fetchBlob(octokit, data.owner, data.repo, sha),
                    embed: async (texts) => {
                        await embedLimiter.acquire();
                        return embedTexts(texts, 'RETRIEVAL_DOCUMENT');
                    },
                    vectors: vectors(),
                },
            );
            await finish(data, branch.id, result, Date.now() - started);
            return { indexed: result.indexed, removed: result.removed, unchanged: result.unchanged };
        } catch (error) {
            if (error instanceof PartialSyncError) {
                // Keep the commit we did index; failed files are retried by the next attempt.
                await prisma.repositoryBranch.update({
                    where: { id: branch.id },
                    data: { latestCommitSha: error.result.commitSha },
                });
            }
            throw error;
        }
    });
}

async function finish(
    data: Extract<IndexJobData, { kind: 'sync' }>,
    branchId: string,
    r: SyncResult,
    durationMs: number,
) {
    await prisma.repositoryBranch.update({
        where: { id: branchId },
        data: { indexingStatus: 'indexed', lastIndexedAt: new Date(), latestCommitSha: r.commitSha },
    });
    await prisma.repoIndexingJob.update({
        where: { id: data.jobId },
        data: { status: 'completed', commitSha: r.commitSha, errorMessage: null },
    });
    const message = `Indexed ${r.indexed} files (${r.chunks} chunks), removed ${r.removed}, ${r.unchanged} unchanged, ${r.skipped} skipped`;
    await event(data.jobId, 'JOB_COMPLETED', 'success', message, { ...r, failed: undefined, durationMs });
    logger.info({ repoId: data.repoId, branchId, ...r, failed: undefined, durationMs }, 'Indexing completed');
}

/** Final failure: the job is failed; the branch keeps serving whatever is indexed, or shows failed if nothing is. */
async function markFailed(data: IndexJobData, reason: string) {
    if (data.kind === 'purge') return;
    await prisma.repoIndexingJob
        .update({ where: { id: data.jobId }, data: { status: 'failed', errorMessage: reason } })
        .catch(() => undefined);
    const indexedFiles = await prisma.indexedFile.count({ where: { branchId: data.branchId, status: 'indexed' } });
    await prisma.repositoryBranch
        .update({ where: { id: data.branchId }, data: { indexingStatus: indexedFiles > 0 ? 'indexed' : 'failed' } })
        .catch(() => undefined);
    await event(data.jobId, 'JOB_FAILED', 'failed', reason);
}

/** Jobs queued by older code have no `kind`. */
const normalize = (data: any): IndexJobData => (data?.kind ? data : { ...data, kind: 'sync' });

const worker = createWorker(
    QUEUES.index,
    async (job: Job<IndexJobData>, token?: string) => {
        job.data = normalize(job.data);
        const data = job.data;
        try {
            if (data.kind === 'purge') {
                await vectors().purgeRepo(data.repoId);
                logger.info({ repoId: data.repoId }, 'Repository vectors purged');
                return { purged: true };
            }
            return await runSync(job, token);
        } catch (error) {
            if (error instanceof DelayedError || error instanceof UnrecoverableError) throw error;
            const last = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
            logger.warn(
                { jobId: job.id, attempt: job.attemptsMade + 1, err: describeError(error) },
                'Indexing attempt failed',
            );
            if (data.kind === 'sync') {
                await event(data.jobId, 'ATTEMPT_FAILED', 'failed', describeError(error), {
                    attempt: job.attemptsMade + 1,
                    ...(error instanceof PartialSyncError ? { failed: error.result.failed.slice(0, 20) } : {}),
                });
            }
            const cause = error instanceof PartialSyncError ? error.cause : error;
            const retryable = isRetryable(cause);
            // Quota exhausted (e.g. Gemini's free daily embedding limit): wait until the provider says it resets,
            // without spending an attempt. Indexing is background work, so waiting hours is fine.
            const wait = retryable ? retryAfterMs(cause) : undefined;
            if (wait !== undefined && wait > 0 && wait <= MAX_QUOTA_WAIT_MS && token) {
                const until = new Date(Date.now() + wait + 5_000);
                if (data.kind === 'sync') {
                    await event(
                        data.jobId,
                        'WAITING_FOR_QUOTA',
                        'pending',
                        `Rate limited; resuming at ${until.toISOString()}`,
                    );
                    await prisma.repoIndexingJob
                        .update({ where: { id: data.jobId }, data: { status: 'pending', nextRetryAt: until } })
                        .catch(() => undefined);
                }
                logger.warn(
                    { jobId: job.id, resumeAt: until.toISOString() },
                    'Embedding quota exhausted; indexing paused',
                );
                await job.moveToDelayed(until.getTime(), token);
                throw new DelayedError();
            }
            if (!retryable || last) throw new UnrecoverableError(describeError(error));
            throw error;
        }
    },
    { concurrency: CONCURRENCY, lockDuration: 10 * 60 * 1000 },
);

worker.on('failed', async (job, error) => {
    if (!job) return;
    const final = error instanceof UnrecoverableError || job.attemptsMade >= (job.opts.attempts ?? 1);
    if (final) await markFailed(normalize(job.data), describeError(error));
});
worker.on('error', (error) => logger.error({ err: describeError(error) }, 'Indexer worker error'));

logger.info({ queue: QUEUES.index, concurrency: CONCURRENCY, embedRpm: EMBED_RPM }, 'Repo indexer started');

async function shutdown(signal: string) {
    logger.info({ signal }, 'Shutting down repo indexer');
    await worker.close();
    await Promise.allSettled([prisma.$disconnect(), redis.quit()]);
    process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
