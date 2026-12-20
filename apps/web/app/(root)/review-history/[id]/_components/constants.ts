import type { ReviewEvent } from '@/lib/use-review-events';

export const statusClasses: Record<ReviewEvent['status'], string> = {
    success: 'border-green-500 bg-green-500/50',
    pending: 'border-yellow-500 bg-yellow-500/50',
    error: 'border-red-500 bg-red-500/50',
};

/** A review event placed on the trace timeline of one run. */
export type ProcessedEvent = ReviewEvent & {
    startOffset: number;
    width: number;
    durationMs: number;
};

export const EVENT_LABELS: Record<string, string> = {
    RUN_QUEUED: 'Run queued',
    REVIEW_STARTED: 'Review started',
    PR_DETAILS_FETCHED: 'PR details fetched',
    CHECK_RUN_CREATED: 'Check run created',
    DIFF_PARSED: 'Diff parsed',
    CONTEXT_RETRIEVAL_STARTED: 'Retrieving code context',
    CONTEXT_RETRIEVED: 'Code context retrieved',
    CONTEXT_SKIPPED: 'Code context skipped',
    AI_REVIEW_STARTED: 'AI review started',
    AI_REVIEW_COMPLETED: 'AI review completed',
    PUBLISHING_STARTED: 'Publishing started',
    ISSUES_POSTED: 'Issues posted',
    COMMENTS_RESOLVED: 'Comments resolved',
    SUMMARY_POSTED: 'Summary posted',
    CHECK_RUN_UPDATED: 'Check run updated',
    REVIEW_RETRYING: 'Retrying review',
    REVIEW_SUPERSEDED: 'Superseded by a newer push',
    REVIEW_COMPLETED: 'Review completed',
    REVIEW_FAILED: 'Review failed',
};

export const eventLabel = (type: string) => EVENT_LABELS[type] ?? type;
