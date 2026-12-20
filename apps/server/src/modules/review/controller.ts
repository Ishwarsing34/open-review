import { createStreamTicket, STREAM_TICKET_TTL_MS } from '@repo/queue';
import type { Response } from 'express';
import { StatusCodes } from 'http-status-codes';
import type { AuthenticatedRequest } from '../../middleware/auth.js';
import { FailResponse, SuccessResponse } from '../../utils/response-helpers.js';
import { getReviewById, getReviewEvents, getUserReviewHistory, getUserReviewStats, userOwnsReview } from './service.js';

const ok = (res: Response, message: string, content: unknown) =>
    res.status(StatusCodes.OK).json(new SuccessResponse.Builder().withMessage(message).withContent(content).build());

const fail = (res: Response, status: number, message: string) =>
    res.status(status).json(new FailResponse.Builder().withMessage(message).withContent({ error: message }).build());

/** Wraps a handler: 401 without a user, 500 (without internals) on unexpected errors. */
function handler(label: string, fn: (req: AuthenticatedRequest, res: Response, userId: string) => Promise<unknown>) {
    return async (req: AuthenticatedRequest, res: Response): Promise<void> => {
        const userId = req.user?.id;
        if (!userId) {
            fail(res, StatusCodes.UNAUTHORIZED, 'Unauthorized');
            return;
        }
        try {
            await fn(req, res, userId);
        } catch (error) {
            console.error(`${label} failed:`, error instanceof Error ? error.message : error);
            fail(res, StatusCodes.INTERNAL_SERVER_ERROR, `Failed to ${label}`);
        }
    };
}

const str = (v: unknown) => (typeof v === 'string' && v.length > 0 ? v : undefined);

export const getReviewHistory = handler('fetch review history', async (req, res, userId) => {
    const page = await getUserReviewHistory(userId, {
        cursor: str(req.query.cursor),
        limit: req.query.limit ? Number(req.query.limit) : undefined,
        repo: str(req.query.repo),
        status: str(req.query.status),
    });
    ok(res, 'Review history fetched successfully', page);
});

export const getReviewStatsHandler = handler('fetch review stats', async (_req, res, userId) => {
    ok(res, 'Review stats fetched successfully', await getUserReviewStats(userId));
});

export const getReviewEventsHandler = handler('fetch review events', async (req, res, userId) => {
    const { id } = req.params as { id: string };
    ok(res, 'Review events fetched successfully', await getReviewEvents(id, userId, str(req.query.runId)));
});

export const getReviewByIdHandler = handler('fetch review', async (req, res, userId) => {
    const { id } = req.params as { id: string };
    const review = await getReviewById(id, userId);
    if (!review) {
        fail(res, StatusCodes.NOT_FOUND, 'Review not found');
        return;
    }
    ok(res, 'Review fetched successfully', review);
});

/** `POST /api/stream-ticket { reviewId }`: a 60-second ticket for the streaming service's `?ticket=`. */
export const createStreamTicketHandler = handler('create stream ticket', async (req, res, userId) => {
    const reviewId = str((req.body as { reviewId?: unknown } | undefined)?.reviewId);
    if (!reviewId) {
        fail(res, StatusCodes.BAD_REQUEST, 'reviewId is required');
        return;
    }
    if (!(await userOwnsReview(reviewId, userId))) {
        fail(res, StatusCodes.NOT_FOUND, 'Review not found');
        return;
    }
    const secret = process.env.BETTER_AUTH_SECRET;
    if (!secret) {
        fail(res, StatusCodes.INTERNAL_SERVER_ERROR, 'Streaming is not configured');
        return;
    }
    const ticket = createStreamTicket(secret, { reviewId, userId });
    ok(res, 'Stream ticket created', { ticket, expiresAt: new Date(Date.now() + STREAM_TICKET_TTL_MS).toISOString() });
});
