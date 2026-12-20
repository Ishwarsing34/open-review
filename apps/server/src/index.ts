import 'dotenv/config';
import { logger } from '@repo/logger';
import cors from 'cors';
import express from 'express';
import { mountBullBoard } from './admin/bull-board.js';
import { authMiddleware } from './middleware/auth.js';
import {
    closeWebhookQueues,
    getWebhookSecret,
    githubRoutes,
    reviewRoutes,
    streamTicketRoutes,
    webhookRoutes,
} from './modules/index.js';

const app = express();
const PORT = process.env.PORT || 5001;

const allowedOrigins = process.env.ALLOWED_ORIGINS?.split(',') || ['http://localhost:3000'];

// Webhooks first: they need the raw body for signature verification, so no JSON parser may run before them.
app.use('/api/webhooks', webhookRoutes);

app.use(
    cors({
        origin: allowedOrigins,
        credentials: true,
    }),
);

app.use(express.json());

app.get('/health', (_req, res) => {
    res.json({ status: 'ok', service: 'server' });
});

app.use('/api/github', authMiddleware, githubRoutes);
app.use('/api/review', authMiddleware, reviewRoutes);
app.use('/api/stream-ticket', streamTicketRoutes);
mountBullBoard(app);

if (!getWebhookSecret()) {
    logger.error('GITHUB_BOT_WEBHOOK_SECRET is not set: every webhook will be rejected until it is configured');
}

const server = app.listen(PORT, () => {
    logger.info({ port: PORT }, 'Server started');
});

async function shutdown(signal: string) {
    logger.info({ signal }, 'Shutting down server');
    server.close();
    await closeWebhookQueues();
    process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
