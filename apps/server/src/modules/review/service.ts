import prisma, { type Prisma } from '@repo/db';
import type { ReviewStats } from '@repo/types';

/**
 * Dashboard read API. Shapes are explicit (no `...row` spreads): Review and ReviewComment hold BigInt GitHub ids,
 * which JSON.stringify cannot serialize, and list endpoints must not ship summaries or comment bodies.
 */

export interface SeverityCounts {
    critical: number;
    warning: number;
    suggestion: number;
}

export interface ReviewListItem {
    id: string;
    prNumber: number;
    prTitle: string;
    prUrl: string;
    status: string;
    createdAt: Date;
    updatedAt: Date;
    repository: { id: string; name: string; owner: string; fullName: string };
    latestRun: { id: string; headSha: string; kind: string; status: string; finishedAt: Date | null } | null;
    runCount: number;
    /** Open issues on GitHub right now, across all pushes. */
    openIssues: SeverityCounts;
}

export interface ReviewHistoryPage {
    items: ReviewListItem[];
    nextCursor: string | null;
}

export interface ReviewRunItem {
    id: string;
    headSha: string;
    baseSha: string | null;
    kind: string;
    status: string;
    trigger: string | null;
    attempt: number;
    stats: unknown;
    error: string | null;
    startedAt: Date | null;
    finishedAt: Date | null;
    createdAt: Date;
}

export interface ReviewCommentItem {
    id: string;
    runId: string;
    path: string;
    line: number;
    severity: string;
    category: string;
    title: string;
    body: string;
    /** open | resolved | outdated */
    state: string;
    resolvedAt: Date | null;
    createdAt: Date;
    /** Link to the comment on GitHub, when it was posted inline. */
    url: string | null;
}

export interface ReviewDetail extends ReviewListItem {
    /** Markdown summary of the latest finished run. */
    summary: string;
    runs: ReviewRunItem[];
    comments: ReviewCommentItem[];
}

export interface ReviewEventItem {
    id: string;
    seq: number;
    reviewId: string;
    runId: string | null;
    type: string;
    queueName: string | null;
    stage: string | null;
    status: string;
    message: string;
    details: string | null;
    createdAt: Date;
}

const listSelect = {
    id: true,
    prNumber: true,
    prTitle: true,
    prUrl: true,
    status: true,
    createdAt: true,
    updatedAt: true,
    latestRunId: true,
    user: { select: { id: true, name: true, owner: true, fullName: true } },
    _count: { select: { runs: true } },
} satisfies Prisma.ReviewSelect;

type ListRow = Prisma.ReviewGetPayload<{ select: typeof listSelect }>;

const emptyCounts = (): SeverityCounts => ({ critical: 0, warning: 0, suggestion: 0 });

function addSeverity(counts: SeverityCounts, severity: string, n: number) {
    const key = severity.toLowerCase();
    if (key === 'critical') counts.critical += n;
    else if (key === 'warning') counts.warning += n;
    else counts.suggestion += n;
}

async function toListItems(rows: ListRow[]): Promise<ReviewListItem[]> {
    const ids = rows.map((r) => r.id);
    const runIds = rows.map((r) => r.latestRunId).filter((id): id is string => !!id);
    const [runs, open] = await Promise.all([
        prisma.reviewRun.findMany({
            where: { id: { in: runIds } },
            select: { id: true, headSha: true, kind: true, status: true, finishedAt: true },
        }),
        prisma.reviewComment.groupBy({
            by: ['reviewId', 'severity'],
            where: { reviewId: { in: ids }, state: 'open' },
            _count: { _all: true },
        }),
    ]);
    return rows.map((r) => {
        const openIssues = emptyCounts();
        for (const g of open) if (g.reviewId === r.id) addSeverity(openIssues, g.severity, g._count._all);
        return {
            id: r.id,
            prNumber: r.prNumber,
            prTitle: r.prTitle,
            prUrl: r.prUrl,
            status: r.status,
            createdAt: r.createdAt,
            updatedAt: r.updatedAt,
            repository: r.user,
            latestRun: runs.find((run) => run.id === r.latestRunId) ?? null,
            runCount: r._count.runs,
            openIssues,
        };
    });
}

export const MAX_PAGE_SIZE = 100;

/** Newest first, cursor = the last item's id. `repo` matches the repository name or full name. */
export async function getUserReviewHistory(
    userId: string,
    opts: { cursor?: string; limit?: number; repo?: string; status?: string } = {},
): Promise<ReviewHistoryPage> {
    const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 20) || 20, 1), MAX_PAGE_SIZE);
    const where: Prisma.ReviewWhereInput = {
        user: {
            userId,
            ...(opts.repo ? { OR: [{ name: opts.repo }, { fullName: opts.repo }] } : {}),
        },
        ...(opts.status ? { status: opts.status } : {}),
    };
    const rows = await prisma.review.findMany({
        where,
        select: listSelect,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit + 1,
        ...(opts.cursor ? { cursor: { id: opts.cursor }, skip: 1 } : {}),
    });
    const page = rows.slice(0, limit);
    return {
        items: await toListItems(page),
        nextCursor: rows.length > limit ? (page[page.length - 1]?.id ?? null) : null,
    };
}

const DAY = 24 * 60 * 60 * 1000;

/** Counts come from SQL aggregates; nothing is loaded row by row. */
export async function getUserReviewStats(userId: string, now = new Date()): Promise<ReviewStats> {
    const mine: Prisma.ReviewWhereInput = { user: { userId } };
    const myComments: Prisma.ReviewCommentWhereInput = { review: { user: { userId } } };
    const weeks = Array.from({ length: 7 }, (_, i) => {
        const end = new Date(now.getTime() - (6 - i) * 7 * DAY);
        return { start: new Date(end.getTime() - 7 * DAY), end };
    });

    const [byStatus, thisWeek, thisMonth, bySeverity, byFile, trend] = await Promise.all([
        prisma.review.groupBy({ by: ['status'], where: mine, _count: { _all: true } }),
        prisma.review.count({ where: { ...mine, createdAt: { gte: new Date(now.getTime() - 7 * DAY) } } }),
        prisma.review.count({ where: { ...mine, createdAt: { gte: new Date(now.getTime() - 30 * DAY) } } }),
        prisma.reviewComment.groupBy({ by: ['severity'], where: myComments, _count: { _all: true } }),
        prisma.reviewComment.groupBy({
            by: ['path'],
            where: myComments,
            _count: { path: true },
            orderBy: { _count: { path: 'desc' } },
            take: 10,
        }),
        Promise.all(
            weeks.map((w) => prisma.review.count({ where: { ...mine, createdAt: { gte: w.start, lt: w.end } } })),
        ),
    ]);

    const status = (s: string) => byStatus.find((g) => g.status === s)?._count._all ?? 0;
    const total = byStatus.reduce((n, g) => n + g._count._all, 0);
    const completed = status('completed');
    const failed = status('failed');
    const severity = emptyCounts();
    for (const g of bySeverity) addSeverity(severity, g.severity, g._count._all);
    const totalIssues = severity.critical + severity.warning + severity.suggestion;

    return {
        total,
        thisWeek,
        thisMonth,
        completed,
        pending: total - completed - failed - status('superseded'),
        failed,
        avgIssuesPerReview: total > 0 ? Math.round((totalIssues / total) * 10) / 10 : 0,
        ...severity,
        trend: weeks.map((w, i) => ({
            week: w.start.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
            count: trend[i] ?? 0,
        })),
        issuesByFile: byFile.map((g) => ({ file: g.path, count: g._count.path })),
    };
}

/** True when the review exists and belongs to one of the user's repositories. */
export async function userOwnsReview(reviewId: string, userId: string): Promise<boolean> {
    const n = await prisma.review.count({ where: { id: reviewId, user: { userId } } });
    return n > 0;
}

/** Saved events in publish order. With `runId`, only that run's events. */
export async function getReviewEvents(reviewId: string, userId: string, runId?: string): Promise<ReviewEventItem[]> {
    if (!(await userOwnsReview(reviewId, userId))) return [];
    return prisma.reviewEvent.findMany({
        where: { reviewId, ...(runId ? { runId } : {}) },
        orderBy: { seq: 'asc' },
        select: {
            id: true,
            seq: true,
            reviewId: true,
            runId: true,
            type: true,
            queueName: true,
            stage: true,
            status: true,
            message: true,
            details: true,
            createdAt: true,
        },
    });
}

export async function getReviewById(reviewId: string, userId: string): Promise<ReviewDetail | null> {
    const row = await prisma.review.findFirst({
        where: { id: reviewId, user: { userId } },
        select: { ...listSelect, review: true },
    });
    if (!row) return null;

    const [[item], runs, comments] = await Promise.all([
        toListItems([row]),
        prisma.reviewRun.findMany({
            where: { reviewId },
            orderBy: { createdAt: 'desc' },
            select: {
                id: true,
                headSha: true,
                baseSha: true,
                kind: true,
                status: true,
                trigger: true,
                attempt: true,
                stats: true,
                error: true,
                startedAt: true,
                finishedAt: true,
                createdAt: true,
                summary: true,
            },
        }),
        prisma.reviewComment.findMany({
            where: { reviewId },
            orderBy: [{ path: 'asc' }, { line: 'asc' }],
            select: {
                id: true,
                runId: true,
                path: true,
                line: true,
                severity: true,
                category: true,
                title: true,
                body: true,
                state: true,
                resolvedAt: true,
                createdAt: true,
                githubCommentId: true,
            },
        }),
    ]);

    const latestSummary = runs.find((r) => r.summary)?.summary ?? row.review;
    return {
        ...(item as ReviewListItem),
        summary: latestSummary,
        runs: runs.map(({ summary: _summary, ...run }) => run),
        comments: comments.map(({ githubCommentId, ...c }) => ({
            ...c,
            url: githubCommentId ? `${row.prUrl}#discussion_r${githubCommentId.toString()}` : null,
        })),
    };
}
