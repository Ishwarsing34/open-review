import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { verifySignature } from './signature.js';

vi.mock('@repo/db', () => ({ default: {} }));
vi.mock('../queues.js', () => ({}));
vi.mock('./queues.js', () => ({}));

const fixture = (name: string) =>
    JSON.parse(readFileSync(join(__dirname, '../../../../../fixtures/webhooks', `${name}.json`), 'utf8'));

describe('verifySignature', () => {
    const secret = 'test-secret';
    const body = Buffer.from('{"zen":"Keep it logically awesome.",  "hook_id": 1}');
    const sign = (b: Buffer) => `sha256=${createHmac('sha256', secret).update(b).digest('hex')}`;

    it('accepts a signature over the raw bytes', () => {
        expect(verifySignature(body, sign(body), secret)).toBe(true);
    });
    it('rejects the same JSON re-encoded (whitespace differs)', () => {
        const reencoded = Buffer.from(JSON.stringify(JSON.parse(body.toString())));
        expect(verifySignature(body, sign(reencoded), secret)).toBe(false);
    });
    it('rejects missing, malformed and wrong-length signatures without throwing', () => {
        expect(verifySignature(body, undefined, secret)).toBe(false);
        expect(verifySignature(body, 'sha1=abc', secret)).toBe(false);
        expect(verifySignature(body, 'sha256=abc', secret)).toBe(false);
        expect(verifySignature(body, sign(body), 'other-secret')).toBe(false);
    });
});

describe('shouldReview', async () => {
    const { shouldReview } = await import('./handlers/pull-request.js');
    afterEach(() => {
        delete process.env.REVIEW_DRAFTS;
    });

    it('reviews opened and synchronize', () => {
        expect(shouldReview(fixture('pull_request.opened')).review).toBe(true);
        expect(shouldReview(fixture('pull_request.synchronize')).review).toBe(true);
        expect(shouldReview({ ...fixture('pull_request.opened'), action: 'ready_for_review' }).review).toBe(true);
    });
    it('skips drafts unless configured', () => {
        expect(shouldReview(fixture('pull_request.opened.draft'))).toEqual({
            review: false,
            reason: 'draft pull request',
        });
        process.env.REVIEW_DRAFTS = 'true';
        expect(shouldReview(fixture('pull_request.opened.draft')).review).toBe(true);
    });
    it('skips other actions and closed PRs', () => {
        expect(shouldReview({ ...fixture('pull_request.opened'), action: 'labeled' }).review).toBe(false);
        const closed = fixture('pull_request.opened');
        closed.pull_request.state = 'closed';
        expect(shouldReview(closed).review).toBe(false);
    });
});
