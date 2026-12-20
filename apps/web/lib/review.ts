'use client';

import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { authClient } from './auth-client';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5001';

// ---------- API shapes (mirror apps/server/src/modules/review/service.ts) ----------

export interface SeverityCounts {
    critical: number;
    warning: number;
    suggestion: number;
}

/** queued | fetching | analyzing | publishing | completed | failed | superseded (legacy: pending) */
export type RunStatus = string;

export interface ReviewListItem {
    id: string;
    prNumber: number;
    prTitle: string;
    prUrl: string;
    status: RunStatus;
    createdAt: string;
    updatedAt: string;
    repository: { id: string; name: string; owner: string; fullName: string };
    latestRun: { id: string; headSha: string; kind: string; status: RunStatus; finishedAt: string | null } | null;
    runCount: number;
    /** Issues open on GitHub right now, across all pushes. */
    openIssues: SeverityCounts;
}

export interface ReviewHistoryPage {
    items: ReviewListItem[];
    nextCursor: string | null;
}

export interface RunStats {
    critical?: number;
    warning?: number;
    suggestion?: number;
    filesReviewed?: number;
    filesSkipped?: number;
    inlineComments?: number;
    tokens?: number;
    durationMs?: number;
    [key: string]: unknown;
}

export interface ReviewRunItem {
    id: string;
    headSha: string;
    baseSha: string | null;
    /** full | incremental */
    kind: string;
    status: RunStatus;
    trigger: string | null;
    attempt: number;
    stats: RunStats | null;
    error: string | null;
    startedAt: string | null;
    finishedAt: string | null;
    createdAt: string;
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
    resolvedAt: string | null;
    createdAt: string;
    url: string | null;
}

export interface ReviewDetail extends ReviewListItem {
    summary: string;
    /** Newest first: one per reviewed commit. */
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
    createdAt: string;
}

export interface ReviewStats {
    total: number;
    thisWeek: number;
    thisMonth: number;
    completed: number;
    pending: number;
    failed: number;
    avgIssuesPerReview: number;
    critical: number;
    warning: number;
    suggestion: number;
    trend: { week: string; count: number }[];
    issuesByFile: { file: string; count: number }[];
}

/** Run states after which nothing changes. */
export const FINAL_RUN_STATUSES = new Set(['completed', 'failed', 'superseded']);
export const isRunActive = (status: string | undefined | null) => !!status && !FINAL_RUN_STATUSES.has(status);

// ---------- fetch helper ----------

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
    const { data: session } = await authClient.getSession();
    if (!session) throw new Error('No session found');

    const response = await fetch(`${API_BASE_URL}${path}`, {
        ...init,
        headers: {
            Authorization: `Bearer ${session.session?.token}`,
            ...(init.body ? { 'Content-Type': 'application/json' } : {}),
            ...init.headers,
        },
        credentials: 'include',
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || !result?.success) {
        const error = new Error(result?.message || `Request failed (${response.status})`) as Error & {
            status?: number;
        };
        error.status = response.status;
        throw error;
    }
    return result.content as T;
}

// ---------- endpoints ----------

export function fetchReviewHistoryPage(opts: { cursor?: string; repo?: string; limit?: number } = {}) {
    const params = new URLSearchParams();
    if (opts.cursor) params.set('cursor', opts.cursor);
    if (opts.repo) params.set('repo', opts.repo);
    if (opts.limit) params.set('limit', String(opts.limit));
    const qs = params.toString();
    return api<ReviewHistoryPage>(`/api/review/history${qs ? `?${qs}` : ''}`);
}

export const fetchReviewById = (reviewId: string) => api<ReviewDetail>(`/api/review/${encodeURIComponent(reviewId)}`);

export const fetchReviewEvents = (reviewId: string, runId?: string) =>
    api<ReviewEventItem[]>(
        `/api/review/events/${encodeURIComponent(reviewId)}${runId ? `?runId=${encodeURIComponent(runId)}` : ''}`,
    );

export const fetchReviewStats = () => api<ReviewStats>('/api/review/stats');

/** A 60-second ticket for the streaming service (session tokens never go in URLs). */
export const fetchStreamTicket = (reviewId: string) =>
    api<{ ticket: string; expiresAt: string }>('/api/stream-ticket', {
        method: 'POST',
        body: JSON.stringify({ reviewId }),
    });

// ---------- hooks ----------

export const reviewKeys = {
    history: (repo?: string) => ['review-history', repo ?? null] as const,
    historyAll: ['review-history'] as const,
    detail: (id: string) => ['review', id] as const,
    stats: ['review-stats'] as const,
};

/** Paginated history, newest first. `fetchNextPage()` loads the next page. */
export function useReviewHistory(opts: { repo?: string; pageSize?: number } = {}) {
    return useInfiniteQuery({
        queryKey: reviewKeys.history(opts.repo),
        queryFn: ({ pageParam }) =>
            fetchReviewHistoryPage({ cursor: pageParam, repo: opts.repo, limit: opts.pageSize }),
        initialPageParam: undefined as string | undefined,
        getNextPageParam: (last) => last.nextCursor ?? undefined,
    });
}

/** Review detail. Polls slowly while idle so a new push shows up; live runs update through SSE instead. */
export function useReview(reviewId: string) {
    return useQuery({
        queryKey: reviewKeys.detail(reviewId),
        queryFn: () => fetchReviewById(reviewId),
        enabled: !!reviewId,
        refetchInterval: (query) => (isRunActive(query.state.data?.status) ? false : 60_000),
    });
}
