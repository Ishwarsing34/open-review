import 'dotenv/config';
import prisma from '@repo/db';
import { logger } from '@repo/logger';
import {
    createQueue,
    createWorker,
    DelayedError,
    type Job,
    QUEUES,
    type ReviewJobData,
    UnrecoverableError,
} from '@repo/queue';
import { getInstallationOctokit } from './github/app-client.js';
import { describeError, isRetryable, retryAfterMs } from './pipeline/errors.js';
import { closeEvents } from './pipeline/events.js';
import { FINAL_STATUSES, finalizeFailed, finalizeFromJob, runReview } from './pipeline/run-review.js';

const CONCURRENCY = Number(process.env.REVIEW_WORKER_CONCURRENCY ?? 3);
const SWEEP_QUEUE = 'review-sweeper';
const STUCK_AFTER_MS = 30 * 60 * 1000;
/** Longest we wait on a provider's retry-after before falling back to normal backoff. */
const MAX_RATE_LIMIT_DELAY_MS = 15 * 60 * 1000;

const worker = createWorker(
    QUEUES.review,
    async (job: Job<ReviewJobData>, token?: string) => {
        logger.info(
            {
                jobId: job.id,
                pr: `${job.data.owner}/${job.data.repo}#${job.data.prNumber}`,
                attempt: job.attemptsMade + 1,
            },
            'Review job started',
        );
        try {
            return await runReview(job);
        } catch (error) {
            const isLast = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
            if (!isRetryable(error) || isLast) throw new UnrecoverableError(describeError(error));
            // Rate limited: wait as long as the provider asked without spending an attempt.
            const wait = retryAfterMs(error);
            if (wait !== undefined && wait > 0 && wait <= MAX_RATE_LIMIT_DELAY_MS && token) {
                await job.moveToDelayed(Date.now() + wait, token);
                throw new DelayedError();
            }
            throw error;
        }
    },
    { concurrency: CONCURRENCY, lockDuration: 5 * 60 * 1000 },
);

worker.on('completed', (job, result) => logger.info({ jobId: job.id, result }, 'Review job finished'));

worker.on('failed', async (job, error) => {
    if (!job) return;
    const final = error instanceof UnrecoverableError || job.attemptsMade >= (job.opts.attempts ?? 1);
    logger.warn(
        { jobId: job.id, attemptsMade: job.attemptsMade, final, err: describeError(error) },
        'Review job failed',
    );
    // Usually already handled inside runReview; this covers failures before it could (idempotent).
    if (final) await finalizeFromJob(job.data, describeError(error)).catch(() => undefined);
});

worker.on('error', (error) => logger.error({ err: describeError(error) }, 'Review worker error'));

// ---------------------------------------------------------------------------
// Sweeper: finish runs stuck without progress (crashed worker, lost job) as failed.
// A job scheduler guarantees one sweep at a time across worker instances.
// ---------------------------------------------------------------------------

const sweepQueue = createQueue(SWEEP_QUEUE, { removeOnComplete: true, removeOnFail: { age: 24 * 3600 } });
await sweepQueue.upsertJobScheduler('sweep-stuck-runs', { every: 10 * 60 * 1000 }, { name: 'sweep' });

export async function sweepStuckRuns(now = Date.now()) {
    const stuck = await prisma.reviewRun.findMany({
        where: { status: { notIn: FINAL_STATUSES }, updatedAt: { lt: new Date(now - STUCK_AFTER_MS) } },
        include: { review: { include: { user: { include: { installation: true } } } } },
        take: 100,
    });
    for (const run of stuck) {
        const repo = run.review.user;
        let octokit: Awaited<ReturnType<typeof getInstallationOctokit>> | undefined;
        try {
            octokit = await getInstallationOctokit(repo.installation.installationId);
        } catch {
            octokit = undefined;
        }
        await finalizeFailed(
            run.reviewId,
            run.id,
            'The review stopped making progress (timed out after 30 minutes)',
            octokit,
            { owner: repo.owner, repo: repo.name },
            run.checkRunId ? Number(run.checkRunId) : undefined,
        );
    }
    if (stuck.length) logger.warn({ count: stuck.length }, 'Swept stuck review runs');
    return stuck.length;
}

const sweepWorker = createWorker(SWEEP_QUEUE, async () => ({ swept: await sweepStuckRuns() }), { concurrency: 1 });
sweepWorker.on('error', (error) => logger.error({ err: describeError(error) }, 'Sweeper error'));

logger.info({ queue: QUEUES.review, concurrency: CONCURRENCY }, 'Review worker started');

async function shutdown(signal: string) {
    logger.info({ signal }, 'Shutting down review worker');
    await Promise.allSettled([worker.close(), sweepWorker.close()]);
    await Promise.allSettled([sweepQueue.close(), closeEvents(), prisma.$disconnect()]);
    process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
