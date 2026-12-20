import prisma from '@repo/db';
import { logger } from '@repo/logger';
import type { Octokit } from 'octokit';
import {
    fetchFileAtRef,
    fetchReviewThreads,
    type RepoRef,
    setThreadResolved,
    type ThreadInfo,
} from '../publish/github.js';
import { mapWithConcurrency } from '../review/batch.js';
import { classifyOpenComments, pathsNeedingContent } from '../review/lifecycle.js';
import { describeError } from './errors.js';

/** Head files fetched per run to check whether flagged code still exists. */
const MAX_CONTENT_FETCHES = 30;

export interface LifecycleOptions {
    reviewId: string;
    runId: string;
    ref: RepoRef;
    prNumber: number;
    headSha: string;
    seen: Set<string>;
    prPaths: Set<string>;
    touchedPaths: Set<string>;
    /** Fingerprints re-reported in this run that were resolved before. */
    reopen: string[];
}

export interface LifecycleSummary {
    resolved: number;
    outdated: number;
    reopened: number;
}

/**
 * After publishing: resolves threads whose flagged code is gone, marks comments on files that left the PR as
 * outdated, and reopens resolved threads whose issue came back. GitHub failures here never fail the review.
 */
export async function updateCommentLifecycle(octokit: Octokit, opts: LifecycleOptions): Promise<LifecycleSummary> {
    const open = await prisma.reviewComment.findMany({
        where: { reviewId: opts.reviewId, state: 'open' },
        select: { id: true, fingerprint: true, path: true, code: true, githubCommentId: true, threadNodeId: true },
    });

    const need = pathsNeedingContent(open, opts).slice(0, MAX_CONTENT_FETCHES);
    const headContent = new Map<string, string | null>();
    await mapWithConcurrency(need, 4, async (path) => {
        try {
            headContent.set(path, await fetchFileAtRef(octokit, opts.ref, path, opts.headSha));
        } catch (error) {
            logger.warn({ path, err: describeError(error) }, 'Could not fetch file to check comment state');
        }
    });

    const { resolve, outdated } = classifyOpenComments(open, { ...opts, headContent });

    const needsThreads =
        resolve.some((c) => open.find((o) => o.id === c.id)?.githubCommentId) || opts.reopen.length > 0;
    let threads = new Map<number, ThreadInfo>();
    if (needsThreads) {
        try {
            threads = await fetchReviewThreads(octokit, opts.ref, opts.prNumber);
        } catch (error) {
            logger.warn(
                { err: describeError(error) },
                'Could not list review threads; states are updated in the DB only',
            );
        }
    }
    const threadFor = (githubCommentId: bigint | null) =>
        githubCommentId ? threads.get(Number(githubCommentId)) : undefined;

    for (const c of resolve) {
        const row = open.find((o) => o.id === c.id);
        const thread = threadFor(row?.githubCommentId ?? null);
        if (thread && !thread.isResolved) {
            await setThreadResolved(octokit, thread.id, true).catch((error) =>
                logger.warn({ commentId: c.id, err: describeError(error) }, 'Could not resolve review thread'),
            );
        }
        await prisma.reviewComment.update({
            where: { id: c.id },
            data: {
                state: 'resolved',
                resolvedAt: new Date(),
                resolvedInRunId: opts.runId,
                ...(thread ? { threadNodeId: thread.id } : {}),
            },
        });
    }

    if (outdated.length) {
        await prisma.reviewComment.updateMany({
            where: { id: { in: outdated.map((c) => c.id) } },
            data: { state: 'outdated' },
        });
    }

    let reopened = 0;
    if (opts.reopen.length) {
        const rows = await prisma.reviewComment.findMany({
            where: { reviewId: opts.reviewId, fingerprint: { in: opts.reopen } },
            select: { id: true, githubCommentId: true },
        });
        for (const row of rows) {
            const thread = threadFor(row.githubCommentId);
            if (thread?.isResolved) {
                await setThreadResolved(octokit, thread.id, false).then(
                    () => reopened++,
                    (error) => logger.warn({ commentId: row.id, err: describeError(error) }, 'Could not reopen thread'),
                );
            }
        }
        await prisma.reviewComment.updateMany({
            where: { id: { in: rows.map((r) => r.id) } },
            data: { resolvedAt: null, resolvedInRunId: null },
        });
    }

    return { resolved: resolve.length, outdated: outdated.length, reopened };
}
