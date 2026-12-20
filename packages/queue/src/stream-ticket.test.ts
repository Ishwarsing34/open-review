import { describe, expect, it } from 'vitest';
import { createStreamTicket, verifyStreamTicket } from './stream-ticket.js';

const secret = 'test-secret';
const claims = { reviewId: 'r1', userId: 'u1' };

describe('stream tickets', () => {
    it('round-trips claims', () => {
        const t = createStreamTicket(secret, claims, 60_000, 1_000);
        expect(verifyStreamTicket(secret, t, 2_000)).toEqual({ ...claims, exp: 61_000 });
    });
    it('rejects expired, forged, tampered and malformed tickets', () => {
        const t = createStreamTicket(secret, claims, 60_000, 1_000);
        expect(verifyStreamTicket(secret, t, 61_000)).toBeNull();
        expect(verifyStreamTicket('other', t, 2_000)).toBeNull();
        const [, mac] = t.split('.');
        const forged = `${Buffer.from(JSON.stringify({ ...claims, reviewId: 'r2', exp: 99_999 })).toString('base64url')}.${mac}`;
        expect(verifyStreamTicket(secret, forged, 2_000)).toBeNull();
        expect(verifyStreamTicket(secret, 'garbage', 2_000)).toBeNull();
        expect(verifyStreamTicket(secret, '', 2_000)).toBeNull();
        expect(verifyStreamTicket('', t, 2_000)).toBeNull();
    });
});
