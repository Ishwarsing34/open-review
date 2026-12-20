import { createEventPublisher, createQueue, QUEUES } from '@repo/queue';

export const reviewQueue = createQueue(QUEUES.review);
export const repoIndexQueue = createQueue(QUEUES.index);
export const eventPublisher = createEventPublisher();

export async function closeWebhookQueues() {
    await Promise.allSettled([reviewQueue.close(), repoIndexQueue.close(), eventPublisher.close()]);
}
