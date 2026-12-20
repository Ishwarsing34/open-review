import prisma from '@repo/db';
import { logger } from '@repo/logger';
import { createEventPublisher, QUEUES, type ReviewEventType } from '@repo/queue';

const publisher = createEventPublisher();

/**
 * Writes the event to the database first (so history survives without the streaming service),
 * then publishes it for live clients. Never throws: progress reporting must not break a review.
 */
export async function emit(
    reviewId: string,
    runId: string | null,
    type: ReviewEventType,
    stage: string,
    status: 'pending' | 'success' | 'error',
    message: string,
    details?: Record<string, unknown>,
): Promise<void> {
    try {
        const row = await prisma.reviewEvent.create({
            data: {
                reviewId,
                runId,
                type,
                queueName: QUEUES.review,
                stage,
                status,
                message,
                details: details ? JSON.stringify(details) : null,
            },
        });
        await publisher.publish(reviewId, {
            id: row.id,
            seq: row.seq,
            ...(runId ? { runId } : {}),
            type,
            queueName: QUEUES.review,
            stage,
            status,
            message,
            ...(details ? { details } : {}),
            createdAt: row.createdAt.toISOString(),
        });
    } catch (error) {
        logger.warn({ reviewId, type, err: (error as Error).message }, 'Failed to record review event');
    }
}

export const closeEvents = () => publisher.close();
