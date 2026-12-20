/** What a handler did with a delivery, stored on WebhookDelivery.status. */
export type HandlerResult = 'queued' | 'processed' | 'ignored';

export interface WebhookContext {
    deliveryId: string;
    event: string;
    payload: any;
}
