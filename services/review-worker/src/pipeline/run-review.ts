import { type ReviewIssue, type ReviewUsage, reviewDiff, summarizeBatches } from '@repo/ai';
import prisma from '@repo/db';
import { logger } from '@repo/logger';
import type { Job, ReviewJobData } from '@repo/queue';
import type { Octokit } from 'octokit';
import { getContext } from '../context/retrieve.js';
import { DEFAULT_FILTER_OPTIONS, filterFiles, globToRegExp } from '../diff/filter.js';
import type { DiffFile } from '../diff/parse.js';
import { parseDiff } from '../diff/parse.js';
import { getInstallationOctokit } from '../github/app-client.js';
import {
    addCounts,
    annotationsFor,
    checkOutput,
    conclusionFor,
    countBySeverity,
    failedCheckOutput,
    inlineCommentBody,
    MAX_INLINE_COMMENTS,
    type ReviewScope,
    summaryBody,
} from '../publish/format.js';
import {
    completeCheckRun,
    createCheckRun,
    existingFingerprints,
    fetchCompare,
    fetchDiff,
    fetchFileAtRef,
    fetchPullRequest,
    type InlineComment,
    postReview,
    type RepoRef,
    upsertSummaryComment,
} from '../publish/github.js';
import { batchFiles, mapWithConcurrency } from '../review/batch.js';
import { instructionsFor, loadRepoConfig } from '../review/config.js';
import { fingerprint } from '../review/fingerprint.js';
import { decideScope, MAX_INCREMENTAL_FILES } from '../review/scope.js';
import { bySeverity, type PlacedIssue, type UnplacedIssue, validateIssues } from '../review/validate.js';
import { describeError, isRetryable, PermanentError, SupersededError } from './errors.js';
import { emit } from './events.js';
import { updateCommentLifecycle } from './lifecycle.js';

export type RunStatus = 'queued' | 'fetching' | 'analyzing' | 'publishing' | 'completed' | 'failed' | 'superseded';
export const ACTIVE_STATUSES: RunStatus[] = ['queued', 'fetching', 'analyzing'];
export const FINAL_STATUSES: RunStatus[] = ['completed', 'failed', 'superseded'];

const TOKEN_BUDGET = Number(process.env.REVIEW_TOKEN_BUDGET ?? 60_000);
const LLM_CONCURRENCY = Number(process.env.REVIEW_LLM_CONCURRENCY ?? 2);

/** The legacy Review.status the current dashboard understands. */
const legacyStatus = (s: RunStatus) => (s === 'completed' ? 'completed' : s === 'failed' ? 'failed' : 'pending');

/** Creates (or finds) the Review for the PR and the ReviewRun for this head SHA. Idempotent. */
export async function ensureRun(data: ReviewJobData) {
    const review = await prisma.review.upsert({
        where: { repositoryId_prNumber: { repositoryId: data.repositoryId, prNumber: data.prNumber } },
        create: {
            repositoryId: data.repositoryId,
            prNumber: data.prNumber,
            prTitle: `PR #${data.prNumber}`,
            prUrl: `https://github.com/${data.owner}/${data.repo}/pull/${data.prNumber}`,
            issues: [],
            status: 'pending',
        },
        update: {},
    });
    const run = await prisma.reviewRun.upsert({
        where: { reviewId_headSha: { reviewId: review.id, headSha: data.headSha } },
        create: { reviewId: review.id, headSha: data.headSha, status: 'queued', trigger: data.trigger },
        update: {},
    });
    return { review, run };
}

class RunContext {
    constructor(
        readonly job: Job<ReviewJobData>,
        readonly reviewId: string,
        readonly runId: string,
        readonly ref: RepoRef,
    ) {}

    async setStatus(status: RunStatus, extra: Record<string, unknown> = {}) {
        await prisma.reviewRun.update({ where: { id: this.runId }, data: { status, ...extra } });
        await prisma.review.updateMany({
            where: { id: this.reviewId, latestRunId: this.runId },
            data: { status: legacyStatus(status) },
        });
    }

    emit(
        type: Parameters<typeof emit>[2],
        stage: string,
        status: 'pending' | 'success' | 'error',
        message: string,
        details?: Record<string, unknown>,
    ) {
        return emit(this.reviewId, this.runId, type, stage, status, message, details);
    }

    /** Stops the run if a newer push superseded it (the webhook marks it). */
    async assertCurrent() {
        const run = await prisma.reviewRun.findUnique({ where: { id: this.runId }, select: { status: true } });
        if (run?.status === 'superseded') throw new SupersededError('A newer commit was pushed');
    }
}

/**
 * Reviews one head commit of one PR: queued → fetching → analyzing → publishing → completed.
 * Retryable errors are rethrown so BullMQ retries; on the final attempt the run, the check run and the
 * dashboard all end up `failed` with a reason. Nothing is left in progress.
 */
export async function runReview(job: Job<ReviewJobData>): Promise<{ status: RunStatus }> {
    const data = job.data;
    const startedAt = Date.now();
    const ref: RepoRef = { owner: data.owner, repo: data.repo };
    const { review, run } = await ensureRun(data);

    if (run.status === 'completed' || run.status === 'superseded') {
        logger.info({ runId: run.id, status: run.status }, 'Run already finished; skipping duplicate job');
        return { status: run.status as RunStatus };
    }

    const ctx = new RunContext(job, review.id, run.id, ref);
    await prisma.$transaction([
        prisma.reviewRun.update({
            where: { id: run.id },
            data: { status: 'fetching', attempt: job.attemptsMade + 1, startedAt: new Date(), error: null },
        }),
        prisma.review.update({ where: { id: review.id }, data: { latestRunId: run.id, status: 'pending' } }),
    ]);
    await ctx.emit('REVIEW_STARTED', 'Fetching', 'pending', `Reviewing commit ${data.headSha.slice(0, 7)}`, {
        attempt: job.attemptsMade + 1,
    });

    let octokit: Octokit | undefined;
    let checkRunId = run.checkRunId ? Number(run.checkRunId) : undefined;

    try {
        octokit = await getInstallationOctokit(data.installationId);

        // 1. fetch ------------------------------------------------------------------------------
        const pr = await fetchPullRequest(octokit, ref, data.prNumber);
        if (pr.head.sha !== data.headSha) throw new SupersededError(`PR head moved to ${pr.head.sha.slice(0, 7)}`);
        if (pr.state !== 'open') throw new PermanentError('The pull request is closed');
        await prisma.review.update({ where: { id: review.id }, data: { prTitle: pr.title, prUrl: pr.html_url } });

        if (!checkRunId) {
            checkRunId = await createCheckRun(octokit, ref, data.headSha);
            await prisma.reviewRun.update({ where: { id: run.id }, data: { checkRunId: BigInt(checkRunId) } });
            await ctx.emit('CHECK_RUN_CREATED', 'Fetching', 'success', 'Check run created');
        }

        // Settings come from the base branch, so a PR cannot turn off or loosen its own review.
        const { config: repoConfig, error: configError } = await loadRepoConfig((path) =>
            fetchFileAtRef(octokit as Octokit, ref, path, pr.base.sha),
        );
        if (configError) logger.warn({ runId: run.id, configError }, 'Invalid repository config; using defaults');
        if (!repoConfig.enabled) {
            const message = 'Reviews are turned off for this repository by .reviewpilot.yml on the base branch.';
            await completeCheckRun(octokit, ref, checkRunId, 'skipped', { title: 'Review skipped', summary: message });
            const stats = { disabled: true, durationMs: Date.now() - startedAt };
            await ctx.setStatus('completed', { summary: message, stats, finishedAt: new Date(), error: null });
            await ctx.emit(
                'REVIEW_COMPLETED',
                'Completed',
                'success',
                'Review skipped: disabled by repository config',
                stats,
            );
            return { status: 'completed' };
        }

        const rawDiff = await fetchDiff(octokit, ref, data.prNumber);
        await ctx.emit('PR_DETAILS_FETCHED', 'Fetching', 'success', `Fetched PR #${data.prNumber}: ${pr.title}`);

        // 2-3. parse, choose scope, filter ----------------------------------------------------------
        const prFiles = parseDiff(rawDiff);
        const { scope, scopeFiles } = await chooseScope(octokit, ref, review.id, data.headSha, prFiles);
        await prisma.reviewRun.update({
            where: { id: run.id },
            data: { kind: scope.kind, baseSha: scope.baseSha ?? null },
        });
        const { reviewable, skipped } = filterFiles(scopeFiles, {
            ...DEFAULT_FILTER_OPTIONS,
            ignore: repoConfig.ignore,
            maxFiles: repoConfig.maxFiles ?? DEFAULT_FILTER_OPTIONS.maxFiles,
        });
        // Comments must land on lines of the PR's own diff, so validation uses the PR version of each file.
        const prByPath = new Map(prFiles.map((f) => [f.path, f]));
        const validationFiles = reviewable.map((f) => prByPath.get(f.path) ?? f);
        await ctx.emit(
            'DIFF_PARSED',
            'Fetching',
            'success',
            `${scope.kind === 'incremental' ? 'Incremental review' : 'Full review'}: ${reviewable.length} files to review, ${skipped.length} skipped`,
            {
                kind: scope.kind,
                ...(scope.baseSha ? { baseSha: scope.baseSha } : {}),
                ...(scope.fullReason ? { fullReason: scope.fullReason } : {}),
                filesReviewed: reviewable.length,
                filesSkipped: skipped.length,
            },
        );

        await ctx.assertCurrent();
        await ctx.setStatus('analyzing');

        // 4. context (optional, time-boxed, never fails the run) -----------------------------------
        let contextSnippets: string[] = [];
        let contextNote: string | undefined;
        if (reviewable.length) {
            await ctx.emit('CONTEXT_RETRIEVAL_STARTED', 'Analyzing', 'pending', 'Looking up related code');
            const context = await getContext(data.repositoryId, pr.head.ref, reviewable);
            contextSnippets = context.snippets;
            contextNote = context.skippedReason;
            await ctx.emit(
                context.skippedReason ? 'CONTEXT_SKIPPED' : 'CONTEXT_RETRIEVED',
                'Analyzing',
                'success',
                context.skippedReason ?? `Found ${context.snippets.length} related snippets`,
            );
        }

        // 5. analyze -----------------------------------------------------------------------------
        const usage: ReviewUsage = { inputTokens: 0, outputTokens: 0 };
        let summary = '';
        const walkthrough: { path: string; change: string }[] = [];
        const issues: ReviewIssue[] = [];

        if (reviewable.length) {
            const batches = batchFiles(reviewable, TOKEN_BUDGET);
            await ctx.emit('AI_REVIEW_STARTED', 'Analyzing', 'pending', `Reviewing ${reviewable.length} files`, {
                batches: batches.length,
            });
            const results = await mapWithConcurrency(batches, LLM_CONCURRENCY, (batch) =>
                reviewDiff({
                    title: pr.title,
                    description: pr.body ?? '',
                    numberedDiff: batch.numberedDiff,
                    context: contextSnippets,
                    instructions: instructionsFor(
                        repoConfig,
                        batch.files.map((f) => f.path),
                        globToRegExp,
                    ),
                }),
            );
            for (const r of results) {
                usage.inputTokens += r.usage.inputTokens;
                usage.outputTokens += r.usage.outputTokens;
                walkthrough.push(...r.output.walkthrough);
                issues.push(...r.output.issues);
            }
            if (results.length === 1) summary = results[0]?.output.summary ?? '';
            else {
                const merged = await summarizeBatches(
                    pr.title,
                    results.map((r) => r.output.summary),
                );
                summary = merged.summary;
                usage.inputTokens += merged.usage.inputTokens;
                usage.outputTokens += merged.usage.outputTokens;
            }
        } else {
            summary =
                scope.kind === 'incremental'
                    ? 'No reviewable changes since the last review.'
                    : 'No files in this pull request needed a review.';
        }

        // 6. validate ------------------------------------------------------------------------------
        const { placed, unplaced, duplicatesDropped } = validateIssues(issues, validationFiles);
        placed.sort(bySeverity);
        const inline = placed.slice(0, MAX_INLINE_COMMENTS);
        const overflow = placed.slice(MAX_INLINE_COMMENTS);
        const counts = countBySeverity([...placed, ...unplaced]);
        await ctx.emit(
            'AI_REVIEW_COMPLETED',
            'Analyzing',
            'success',
            `Found ${placed.length + unplaced.length} issues`,
            {
                ...counts,
                inline: inline.length,
                unplaced: unplaced.length,
                duplicatesDropped,
                tokens: usage.inputTokens + usage.outputTokens,
            },
        );

        await ctx.assertCurrent();
        await ctx.setStatus('publishing');
        await ctx.emit('PUBLISHING_STARTED', 'Publishing', 'pending', 'Posting the review to GitHub');

        // 7. publish -------------------------------------------------------------------------------
        const { postedCount, newCount, failedIssues, reopen } = await publishInline(ctx, octokit, data, inline);
        const other: (UnplacedIssue | PlacedIssue)[] = [...unplaced, ...overflow, ...failedIssues];
        const postedInline = inline.filter((i) => !failedIssues.includes(i));

        const lifecycle = await updateCommentLifecycle(octokit, {
            reviewId: review.id,
            runId: run.id,
            ref,
            prNumber: data.prNumber,
            headSha: data.headSha,
            seen: new Set(placed.map((i) => fingerprint(i.path, i.codeAtLine, i.category))),
            prPaths: new Set(prFiles.filter((f) => f.status !== 'deleted').map((f) => f.path)),
            touchedPaths: new Set(scopeFiles.map((f) => f.path)),
            reopen,
        });
        if (lifecycle.resolved || lifecycle.outdated || lifecycle.reopened) {
            await ctx.emit(
                'COMMENTS_RESOLVED',
                'Publishing',
                'success',
                `${lifecycle.resolved} resolved, ${lifecycle.outdated} outdated, ${lifecycle.reopened} reopened`,
                { ...lifecycle },
            );
        }
        const progress = await reviewProgress(review.id, run.id, newCount);
        const conclusionCounts = addCounts(progress.open, countBySeverity(other));

        const body = summaryBody({
            headSha: data.headSha,
            summary,
            walkthrough,
            inline: postedInline,
            other,
            skipped,
            filesReviewed: reviewable.length,
            scope,
            progress,
            ...(contextNote ? { contextNote } : {}),
            ...(configError ? { configNote: configError } : {}),
        });
        const existingSummary = await prisma.review.findUnique({
            where: { id: review.id },
            select: { summaryCommentId: true },
        });
        const summaryCommentId = await upsertSummaryComment(
            octokit,
            ref,
            data.prNumber,
            body,
            existingSummary?.summaryCommentId ? Number(existingSummary.summaryCommentId) : undefined,
        );
        await prisma.review.update({ where: { id: review.id }, data: { summaryCommentId: BigInt(summaryCommentId) } });
        await ctx.emit('SUMMARY_POSTED', 'Publishing', 'success', 'Summary comment updated');

        // The check reflects the whole PR (issues still open from earlier pushes count), not just this push.
        const output = checkOutput(conclusionCounts, summary);
        const conclusion = conclusionFor(conclusionCounts);
        await completeCheckRun(octokit, ref, checkRunId, conclusion, output, annotationsFor(postedInline));
        await ctx.emit('CHECK_RUN_UPDATED', 'Publishing', 'success', `Check run finished: ${conclusion}`);

        const stats = {
            ...counts,
            kind: scope.kind,
            open: progress.open,
            resolved: lifecycle.resolved,
            filesReviewed: reviewable.length,
            filesSkipped: skipped.length,
            inlineComments: postedCount,
            tokens: usage.inputTokens + usage.outputTokens,
            durationMs: Date.now() - startedAt,
        };
        await ctx.setStatus('completed', { summary: body, stats, finishedAt: new Date(), error: null });
        await prisma.review.updateMany({
            where: { id: review.id, latestRunId: run.id },
            data: { review: body, issues: await legacyIssues(review.id, unplaced) },
        });
        await ctx.emit('REVIEW_COMPLETED', 'Completed', 'success', output.title, stats);
        return { status: 'completed' };
    } catch (error) {
        return handleFailure(ctx, error, octokit, checkRunId);
    }
}

/** Stores comments first, skips ones already on GitHub (retries, re-deliveries), then posts the rest as one review. */
async function publishInline(ctx: RunContext, octokit: Octokit, data: ReviewJobData, inline: PlacedIssue[]) {
    const withFp = inline.map((issue) => ({ issue, fp: fingerprint(issue.path, issue.codeAtLine, issue.category) }));
    const previouslyResolved = await prisma.reviewComment.findMany({
        where: { reviewId: ctx.reviewId, fingerprint: { in: withFp.map((w) => w.fp) }, state: { not: 'open' } },
        select: { fingerprint: true },
    });

    for (const { issue, fp } of withFp) {
        await prisma.reviewComment.upsert({
            where: { reviewId_fingerprint: { reviewId: ctx.reviewId, fingerprint: fp } },
            create: {
                reviewId: ctx.reviewId,
                runId: ctx.runId,
                fingerprint: fp,
                path: issue.path,
                line: issue.line,
                severity: issue.severity,
                category: issue.category,
                title: issue.title,
                body: inlineCommentBody(issue, fp),
                code: issue.codeAtLine,
                state: 'open',
            },
            update: { runId: ctx.runId, line: issue.line, code: issue.codeAtLine, state: 'open' },
        });
    }

    // Source of truth for "already posted" is GitHub itself, so a crash between posting and saving is harmless.
    const onGitHub = await existingFingerprints(octokit, ctx.ref, data.prNumber);
    for (const posted of onGitHub.values()) {
        await prisma.reviewComment.updateMany({
            where: { reviewId: ctx.reviewId, fingerprint: posted.fingerprint, githubCommentId: null },
            data: { githubCommentId: BigInt(posted.githubCommentId) },
        });
    }

    const toPost: (InlineComment & { issue: PlacedIssue })[] = withFp
        .filter(({ fp }) => !onGitHub.has(fp))
        .map(({ issue, fp }) => ({
            issue,
            fingerprint: fp,
            path: issue.path,
            line: issue.line,
            body: inlineCommentBody(issue, fp),
        }));

    const counts = countBySeverity(toPost.map((c) => c.issue));
    const reviewBody = `ReviewPilot found ${toPost.length} new issue${toPost.length === 1 ? '' : 's'} (🔴 ${counts.critical} · 🟡 ${counts.warning} · 🔵 ${counts.suggestion}). See the summary comment for details.`;
    const { posted, failed } = await postReview(octokit, ctx.ref, data.prNumber, data.headSha, reviewBody, toPost);

    for (const p of posted) {
        await prisma.reviewComment.updateMany({
            where: { reviewId: ctx.reviewId, fingerprint: p.fingerprint },
            data: { githubCommentId: BigInt(p.githubCommentId) },
        });
    }
    const failedFps = new Set(failed.map((f) => f.fingerprint));
    if (failedFps.size) {
        await prisma.reviewComment.deleteMany({
            where: { reviewId: ctx.reviewId, fingerprint: { in: [...failedFps] }, githubCommentId: null },
        });
    }
    const failedIssues = toPost.filter((c) => failedFps.has(c.fingerprint)).map((c) => c.issue);
    await ctx.emit('ISSUES_POSTED', 'Publishing', 'success', `Posted ${posted.length} inline comments`, {
        posted: posted.length,
        alreadyPresent: withFp.length - toPost.length,
        rejected: failed.length,
    });
    return {
        postedCount: posted.length + (withFp.length - toPost.length),
        newCount: posted.length,
        failedIssues,
        reopen: previouslyResolved.map((r) => r.fingerprint),
    };
}

async function handleFailure(
    ctx: RunContext,
    error: unknown,
    octokit: Octokit | undefined,
    checkRunId: number | undefined,
): Promise<{ status: RunStatus }> {
    const reason = describeError(error);

    if (error instanceof SupersededError) {
        logger.info({ runId: ctx.runId, reason }, 'Run superseded');
        await ctx.setStatus('superseded', { finishedAt: new Date(), error: reason });
        if (octokit && checkRunId) {
            await completeCheckRun(octokit, ctx.ref, checkRunId, 'neutral', {
                title: 'Superseded by a newer commit',
                summary: 'A newer commit was pushed; ReviewPilot reviews that one instead.',
            }).catch((e) => logger.warn({ err: describeError(e) }, 'Could not close superseded check run'));
        }
        await ctx.emit('REVIEW_SUPERSEDED', 'Superseded', 'success', reason);
        return { status: 'superseded' };
    }

    const maxAttempts = ctx.job.opts.attempts ?? 1;
    const isLastAttempt = ctx.job.attemptsMade + 1 >= maxAttempts;
    const retryable = isRetryable(error);

    if (retryable && !isLastAttempt) {
        logger.warn(
            { runId: ctx.runId, attempt: ctx.job.attemptsMade + 1, reason },
            'Review attempt failed; will retry',
        );
        await ctx.setStatus('queued', { error: reason });
        await ctx.emit(
            'REVIEW_RETRYING',
            'Retrying',
            'error',
            `Attempt ${ctx.job.attemptsMade + 1} failed: ${reason}. Retrying.`,
        );
        throw error; // BullMQ schedules the retry with backoff
    }

    logger.error({ runId: ctx.runId, reason, retryable }, 'Review failed');
    await finalizeFailed(ctx.reviewId, ctx.runId, reason, octokit, ctx.ref, checkRunId);
    throw error; // the processor converts non-retryable errors into UnrecoverableError
}

/** Marks a run failed everywhere: DB, check run, dashboard. Idempotent, never throws. */
export async function finalizeFailed(
    reviewId: string,
    runId: string,
    reason: string,
    octokit: Octokit | undefined,
    ref: RepoRef,
    checkRunId: number | undefined,
) {
    try {
        await prisma.reviewRun.update({
            where: { id: runId },
            data: { status: 'failed', error: reason, finishedAt: new Date() },
        });
        await prisma.review.updateMany({ where: { id: reviewId, latestRunId: runId }, data: { status: 'failed' } });
    } catch (e) {
        logger.error({ runId, err: describeError(e) }, 'Could not mark run failed in the database');
    }
    if (octokit && checkRunId) {
        await completeCheckRun(octokit, ref, checkRunId, 'failure', failedCheckOutput(reason)).catch((e) =>
            logger.error({ runId, err: describeError(e) }, 'Could not finalize failed check run'),
        );
    }
    await emit(reviewId, runId, 'REVIEW_FAILED', 'Failed', 'error', `Review failed: ${reason}`);
}

/** Backstop for errors thrown before runReview's own handling (e.g. the database was down at start). */
export async function finalizeFromJob(data: ReviewJobData, reason: string) {
    const review = await prisma.review.findUnique({
        where: { repositoryId_prNumber: { repositoryId: data.repositoryId, prNumber: data.prNumber } },
    });
    if (!review) return;
    const run = await prisma.reviewRun.findUnique({
        where: { reviewId_headSha: { reviewId: review.id, headSha: data.headSha } },
    });
    if (!run || FINAL_STATUSES.includes(run.status as RunStatus)) return;
    let octokit: Octokit | undefined;
    try {
        octokit = await getInstallationOctokit(data.installationId);
    } catch {
        octokit = undefined;
    }
    await finalizeFailed(
        review.id,
        run.id,
        reason,
        octokit,
        { owner: data.owner, repo: data.repo },
        run.checkRunId ? Number(run.checkRunId) : undefined,
    );
}

/** Full review the first time and after history rewrites; otherwise only the commits since the last review. */
async function chooseScope(
    octokit: Octokit,
    ref: RepoRef,
    reviewId: string,
    headSha: string,
    prFiles: DiffFile[],
): Promise<{ scope: ReviewScope; scopeFiles: DiffFile[] }> {
    const previous = await prisma.reviewRun.findFirst({
        where: { reviewId, status: 'completed', headSha: { not: headSha } },
        orderBy: { finishedAt: 'desc' },
        select: { headSha: true },
    });
    if (!previous) return { scope: { kind: 'full' }, scopeFiles: prFiles };

    const compare = await fetchCompare(octokit, ref, previous.headSha, headSha, MAX_INCREMENTAL_FILES);
    const decision = decideScope(previous.headSha, compare);
    if (decision.kind === 'full') return { scope: { kind: 'full', fullReason: decision.reason }, scopeFiles: prFiles };
    if (compare === 'missing') return { scope: { kind: 'full' }, scopeFiles: prFiles }; // unreachable: decideScope said full
    // Only files that are still part of the PR (a merge from the base branch brings in unrelated files).
    const prPaths = new Set(prFiles.map((f) => f.path));
    const scopeFiles = parseDiff(compare.diff).filter((f) => prPaths.has(f.path));
    return { scope: { kind: 'incremental', baseSha: decision.baseSha }, scopeFiles };
}

/** Totals across every push of the PR, from ReviewComment. */
async function reviewProgress(reviewId: string, runId: string, newThisRun: number) {
    const [open, resolvedTotal, resolvedThisRun] = await Promise.all([
        prisma.reviewComment.findMany({ where: { reviewId, state: 'open' }, select: { severity: true } }),
        prisma.reviewComment.count({ where: { reviewId, state: 'resolved' } }),
        prisma.reviewComment.count({ where: { reviewId, state: 'resolved', resolvedInRunId: runId } }),
    ]);
    return {
        open: countBySeverity(open as { severity: 'critical' | 'warning' | 'suggestion' }[]),
        resolvedTotal,
        resolvedThisRun,
        newThisRun,
    };
}

/** Legacy Review.issues for the current dashboard: every open inline issue plus this run's other observations. */
async function legacyIssues(reviewId: string, unplaced: UnplacedIssue[]): Promise<string[]> {
    const open = await prisma.reviewComment.findMany({
        where: { reviewId, state: 'open' },
        orderBy: { createdAt: 'asc' },
    });
    return [
        ...open.map((c) =>
            JSON.stringify({
                file: c.path,
                line: c.line,
                severity: c.severity,
                category: c.category,
                description: c.title,
                commentBody: c.body.replace(/<!-- reviewpilot:[^>]*-->/g, '').trim(),
                diff: { oldCode: c.code, newCode: '' },
            }),
        ),
        ...unplaced.map(legacyIssueJson),
    ];
}

function legacyIssueJson(issue: PlacedIssue | UnplacedIssue): string {
    return JSON.stringify({
        file: issue.path,
        line: issue.line,
        severity: issue.severity,
        category: issue.category,
        description: `${issue.title}\n\n${issue.explanation}`,
        commentBody: issue.explanation,
        diff: { oldCode: 'codeAtLine' in issue ? issue.codeAtLine : issue.quote, newCode: issue.suggestedFix ?? '' },
    });
}
