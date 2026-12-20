import prisma from '@repo/db';
import { logger } from '@repo/logger';
import { addJob, QUEUES, type ReviewJobData, reviewJobId } from '@repo/queue';
import { eventPublisher, reviewQueue } from '../queues.js';
import type { HandlerResult, WebhookContext } from './types.js';

const REVIEW_ACTIONS = new Set(['opened', 'reopened', 'ready_for_review', 'synchronize']);
const ACTIVE_RUN_STATUSES = ['queued', 'fetching', 'analyzing'];

export const reviewDrafts = () => process.env.REVIEW_DRAFTS === 'true';

/** Decides whether a pull_request delivery should trigger a review (pure, for tests). */
export function shouldReview(payload: any): { review: boolean; reason?: string } {
    if (!REVIEW_ACTIONS.has(payload?.action)) return { review: false, reason: `action ${payload?.action}` };
    const pr = payload.pull_request;
    if (!pr?.head?.sha || !payload.repository?.id || !payload.installation?.id) {
        return { review: false, reason: 'missing pull request, repository or installation' };
    }
    if (pr.state !== 'open') return { review: false, reason: 'pull request is not open' };
    if (pr.draft && !reviewDrafts()) return { review: false, reason: 'draft pull request' };
    return { review: true };
}

export async function handlePullRequest({ deliveryId, payload }: WebhookContext): Promise<HandlerResult> {
    const decision = shouldReview(payload);
    if (!decision.review) {
        logger.info({ deliveryId, reason: decision.reason }, 'Pull request event ignored');
        return 'ignored';
    }
    const pr = payload.pull_request;
    const repo = payload.repository;

    const repository = await prisma.repository.findFirst({
        where: { OR: [{ githubId: String(repo.id) }, { fullName: repo.full_name }] },
    });
    if (!repository) {
        logger.warn({ deliveryId, repoId: repo.id }, 'Repository is not connected; ignoring pull request');
        return 'ignored';
    }

    const headSha: string = pr.head.sha;
    const review = await prisma.review.upsert({
        where: { repositoryId_prNumber: { repositoryId: repository.id, prNumber: pr.number } },
        create: {
            repositoryId: repository.id,
            prNumber: pr.number,
            prTitle: pr.title ?? `PR #${pr.number}`,
            prUrl: pr.html_url ?? `https://github.com/${repo.full_name}/pull/${pr.number}`,
            issues: [],
            status: 'pending',
        },
        update: { prTitle: pr.title ?? undefined, status: 'pending' },
    });

    // A new push makes in-flight runs of older commits pointless; the worker stops them between steps.
    const superseded = await prisma.reviewRun.updateMany({
        where: { reviewId: review.id, headSha: { not: headSha }, status: { in: ACTIVE_RUN_STATUSES } },
        data: { status: 'superseded', error: `Superseded by ${headSha.slice(0, 7)}`, finishedAt: new Date() },
    });

    const run = await prisma.reviewRun.upsert({
        where: { reviewId_headSha: { reviewId: review.id, headSha } },
        create: { reviewId: review.id, headSha, status: 'queued', trigger: payload.action },
        update: {},
    });
    await prisma.review.update({ where: { id: review.id }, data: { latestRunId: run.id } });

    if (run.status === 'completed') {
        logger.info({ deliveryId, runId: run.id }, 'This commit was already reviewed; nothing to do');
        await prisma.review.update({ where: { id: review.id }, data: { status: 'completed' } });
        return 'ignored';
    }

    const jobId = reviewJobId({ repositoryId: repository.id, prNumber: pr.number, headSha });
    if (run.status === 'failed' || run.status === 'superseded') {
        // Give the commit a fresh run: failed jobs are kept for a week and would block a job with the same id.
        const old = await reviewQueue.getJob(jobId);
        if (old && ((await old.isFailed()) || (await old.isCompleted()))) await old.remove();
        await prisma.reviewRun.update({
            where: { id: run.id },
            data: { status: 'queued', error: null, finishedAt: null, trigger: payload.action },
        });
    }

    const job: ReviewJobData = {
        repositoryId: repository.id,
        owner: repo.owner.login,
        repo: repo.name,
        prNumber: pr.number,
        headSha,
        installationId: String(payload.installation.id),
        trigger: payload.action,
        deliveryId,
    };
    await addJob(reviewQueue, QUEUES.review, job, { jobId });

    const event = await prisma.reviewEvent.create({
        data: {
            reviewId: review.id,
            runId: run.id,
            type: 'RUN_QUEUED',
            queueName: QUEUES.review,
            stage: 'Queued',
            status: 'pending',
            message: `Review queued for commit ${headSha.slice(0, 7)}`,
        },
    });
    await eventPublisher
        .publish(review.id, {
            id: event.id,
            seq: event.seq,
            runId: run.id,
            type: 'RUN_QUEUED',
            queueName: QUEUES.review,
            stage: 'Queued',
            status: 'pending',
            message: event.message,
            createdAt: event.createdAt.toISOString(),
        })
        .catch(() => undefined);

    logger.info(
        { deliveryId, reviewId: review.id, runId: run.id, prNumber: pr.number, superseded: superseded.count },
        'Review queued',
    );
    return 'queued';
}
