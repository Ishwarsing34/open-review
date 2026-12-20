import { createPubSub } from '@repo/redis';

const EVENTS_CHANNEL_PREFIX = 'review-events:';

export type ReviewEventType =
    // review-worker stages (one per ReviewRun state)
    | 'RUN_QUEUED'
    | 'REVIEW_STARTED'
    | 'PR_DETAILS_FETCHED'
    | 'CHECK_RUN_CREATED'
    | 'DIFF_PARSED'
    | 'CONTEXT_RETRIEVAL_STARTED'
    | 'CONTEXT_RETRIEVED'
    | 'CONTEXT_SKIPPED'
    | 'AI_REVIEW_STARTED'
    | 'AI_REVIEW_COMPLETED'
    | 'PUBLISHING_STARTED'
    | 'ISSUES_POSTED'
    | 'COMMENTS_RESOLVED'
    | 'SUMMARY_POSTED'
    | 'CHECK_RUN_UPDATED'
    | 'REVIEW_RETRYING'
    | 'REVIEW_SUPERSEDED'
    | 'REVIEW_COMPLETED'
    | 'REVIEW_FAILED'
    // legacy (pr-processor / ai-review-worker)
    | 'COMMENT_POSTED'
    | 'REVIEW_RECORD_CREATED';

/** Event types after which a run does not change any more. */
export const FINAL_REVIEW_EVENTS: ReadonlySet<ReviewEventType> = new Set([
    'REVIEW_COMPLETED',
    'REVIEW_FAILED',
    'REVIEW_SUPERSEDED',
]);

export interface ReviewEventMessage {
    reviewId: string;
    /** ReviewRun.id, when the event belongs to a run. */
    runId?: string;
    /** ReviewEvent.seq: monotonic, used by clients to order and dedupe. */
    seq?: number;
    /** ReviewEvent.id */
    id?: string;
    type: ReviewEventType;
    queueName: string;
    stage: string;
    status: 'pending' | 'success' | 'error';
    message: string;
    details?: Record<string, unknown>;
    createdAt?: string;
}

export const getReviewChannel = (reviewId: string): string => {
    return `${EVENTS_CHANNEL_PREFIX}${reviewId}`;
};

export const createEventPublisher = () => {
    const publisher = createPubSub();

    return {
        async publish(reviewId: string, event: Omit<ReviewEventMessage, 'reviewId'>): Promise<void> {
            const channel = getReviewChannel(reviewId);
            const fullEvent: ReviewEventMessage = {
                ...event,
                reviewId,
            };
            await publisher.publish(channel, JSON.stringify(fullEvent));
        },

        async publishStage(
            reviewId: string,
            type: ReviewEventType,
            queueName: string,
            stage: string,
            status: 'pending' | 'success' | 'error',
            message: string,
            details?: Record<string, unknown>,
        ): Promise<void> {
            await this.publish(reviewId, {
                type,
                queueName,
                stage,
                status,
                message,
                ...(details ? { details } : {}),
            });
        },

        async close(): Promise<void> {
            await publisher.quit();
        },
    };
};

export type EventPublisher = ReturnType<typeof createEventPublisher>;
