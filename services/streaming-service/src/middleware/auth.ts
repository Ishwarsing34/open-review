import { verifyStreamTicket } from '@repo/queue';
import type { NextFunction, Request, Response } from 'express';
import { auth } from '../auth.js';

export interface AuthenticatedRequest extends Request {
    user?: {
        id: string;
        email?: string;
        name?: string;
    };
    /** Set when the request carried a valid stream ticket: the ticket already proves access to this review. */
    ticketReviewId?: string;
}

async function validateToken(token: string) {
    const session = await auth.api.getSession({
        headers: new Headers({
            Authorization: `Bearer ${token}`,
        }),
    });
    return session?.user;
}

/**
 * Browsers authenticate with `?ticket=` (a 60-second signed ticket from the API server), because EventSource
 * cannot send headers. Other clients may send `Authorization: Bearer <session>`. Session tokens in the query
 * string are no longer accepted: URLs end up in logs.
 */
export async function authenticateUser(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    const ticket = typeof req.query.ticket === 'string' ? req.query.ticket : undefined;
    if (ticket) {
        const claims = verifyStreamTicket(process.env.BETTER_AUTH_SECRET ?? '', ticket);
        if (!claims) {
            res.status(401).json({ error: 'Invalid or expired stream ticket' });
            return;
        }
        req.user = { id: claims.userId };
        req.ticketReviewId = claims.reviewId;
        next();
        return;
    }

    const token = req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : undefined;
    if (!token) {
        res.status(401).json({ error: 'Missing stream ticket' });
        return;
    }

    const user = await validateToken(token);
    if (!user) {
        res.status(401).json({ error: 'Invalid or expired session' });
        return;
    }

    req.user = { id: user.id, email: user.email, name: user.name };
    next();
}
