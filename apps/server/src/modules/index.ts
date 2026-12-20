import githubRoutes from './github/route.js';
import reviewRoutes from './review/route.js';
import streamTicketRoutes from './review/ticket-route.js';
import { closeWebhookQueues } from './webhook/queues.js';
import { getWebhookSecret, webhookRoutes } from './webhook/route.js';

export { githubRoutes, reviewRoutes, streamTicketRoutes, webhookRoutes, closeWebhookQueues, getWebhookSecret };
