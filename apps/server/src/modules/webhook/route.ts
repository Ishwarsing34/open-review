import prisma from '@repo/db';
import { logger } from '@repo/logger';
import express from 'express';
import { handleInstallation, handleInstallationRepositories } from './handlers/installation.js';
import { handlePullRequest } from './handlers/pull-request.js';
import { handlePush } from './handlers/push.js';
import type { HandlerResult, WebhookContext } from './handlers/types.js';
import { verifySignature } from './signature.js';

const HANDLERS: Record<string, (ctx: WebhookContext) => Promise<HandlerResult>> = {
    installation: handleInstallation,
    installation_repositories: handleInstallationRepositories,
    pull_request: handlePullRequest,
    push: handlePush,
};

export const getWebhookSecret = () => process.env.GITHUB_BOT_WEBHOOK_SECRET;

const isUniqueViolation = (e: unknown) => (e as { code?: string })?.code === 'P2002';

const router = express.Router();

// Raw body: the HMAC must be computed over the exact bytes GitHub sent.
router.post('/github', express.raw({ type: '*/*', limit: '25mb' }), async (req, res) => {
    const secret = getWebhookSecret();
    if (!secret) {
        // Fail closed: never accept unauthenticated webhooks.
        logger.error('GITHUB_BOT_WEBHOOK_SECRET is not set; rejecting webhook');
        return res.status(500).json({ error: 'Webhook secret not configured' });
    }

    const raw: Buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!verifySignature(raw, req.get('x-hub-signature-256'), secret)) {
        logger.warn({ delivery: req.get('x-github-delivery') }, 'Invalid webhook signature');
        return res.sendStatus(401);
    }

    const event = req.get('x-github-event') ?? '';
    const deliveryId = req.get('x-github-delivery') ?? '';
    if (!deliveryId) return res.status(400).json({ error: 'Missing X-GitHub-Delivery' });

    let payload: any;
    try {
        payload = JSON.parse(raw.toString('utf8'));
    } catch {
        return res.status(400).json({ error: 'Invalid JSON' });
    }

    const handler = HANDLERS[event];
    if (!handler) {
        logger.info({ event, deliveryId }, 'Webhook event ignored');
        return res.status(202).json({ status: 'ignored' });
    }

    // Idempotency: one row per delivery id. A redelivery of a processed delivery is a no-op.
    try {
        await prisma.webhookDelivery.create({
            data: { id: deliveryId, event, action: payload.action ?? null, status: 'received' },
        });
    } catch (error) {
        if (isUniqueViolation(error)) {
            logger.info({ event, deliveryId }, 'Duplicate webhook delivery ignored');
            return res.status(200).json({ status: 'duplicate' });
        }
        throw error;
    }

    try {
        const status = await handler({ deliveryId, event, payload });
        await prisma.webhookDelivery.update({ where: { id: deliveryId }, data: { status } });
        logger.info({ event, action: payload.action, deliveryId, status }, 'Webhook handled');
        return res.status(202).json({ status });
    } catch (error) {
        logger.error({ event, deliveryId, err: (error as Error).message }, 'Webhook handler failed');
        // Forget the delivery so a manual "Redeliver" from GitHub can try again.
        await prisma.webhookDelivery.delete({ where: { id: deliveryId } }).catch(() => undefined);
        return res.status(500).json({ error: 'Webhook processing failed' });
    }
});

export { router as webhookRoutes };
