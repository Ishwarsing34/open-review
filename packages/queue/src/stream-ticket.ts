import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Short-lived, signed permission to stream one review's events. The web app trades its session for a ticket at
 * `POST /api/stream-ticket` and passes the ticket in the EventSource URL, so session tokens never appear in URLs
 * (and so in proxy or access logs). Stateless: any process holding the secret can verify it.
 */
export interface StreamTicket {
    reviewId: string;
    userId: string;
    /** Expiry, ms since epoch. */
    exp: number;
}

export const STREAM_TICKET_TTL_MS = 60_000;

const sign = (body: string, secret: string) => createHmac('sha256', secret).update(body).digest('base64url');

export function createStreamTicket(
    secret: string,
    claims: Omit<StreamTicket, 'exp'>,
    ttlMs = STREAM_TICKET_TTL_MS,
    now = Date.now(),
): string {
    if (!secret) throw new Error('Stream ticket secret is not configured');
    const body = Buffer.from(JSON.stringify({ ...claims, exp: now + ttlMs })).toString('base64url');
    return `${body}.${sign(body, secret)}`;
}

/** The ticket's claims, or null if it is malformed, forged or expired. */
export function verifyStreamTicket(secret: string, ticket: string, now = Date.now()): StreamTicket | null {
    if (!secret || typeof ticket !== 'string') return null;
    const [body, mac] = ticket.split('.');
    if (!body || !mac) return null;
    const expected = Buffer.from(sign(body, secret));
    const given = Buffer.from(mac);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
    try {
        const claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as StreamTicket;
        if (
            typeof claims.reviewId !== 'string' ||
            typeof claims.userId !== 'string' ||
            typeof claims.exp !== 'number'
        ) {
            return null;
        }
        return claims.exp > now ? claims : null;
    } catch {
        return null;
    }
}
