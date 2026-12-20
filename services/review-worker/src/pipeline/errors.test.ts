import { describe, expect, it } from 'vitest';
import { describeError, isRetryable, PermanentError, retryAfterMs, SupersededError } from './errors.js';

const httpError = (status: number, headers: Record<string, string> = {}, message = 'boom') =>
    Object.assign(new Error(message), { status, response: { headers } });

describe('isRetryable', () => {
    it('retries rate limits, server errors and network failures', () => {
        expect(isRetryable(httpError(429))).toBe(true);
        expect(isRetryable(httpError(502))).toBe(true);
        expect(isRetryable(Object.assign(new Error('x'), { code: 'ECONNRESET' }))).toBe(true);
        expect(isRetryable(new TypeError('fetch failed'))).toBe(true);
        expect(isRetryable(httpError(403, { 'x-ratelimit-remaining': '0' }))).toBe(true);
        expect(isRetryable(Object.assign(new Error('bad'), { name: 'ReviewOutputError' }))).toBe(true);
    });
    it('unwraps the AI SDK RetryError', () => {
        const inner = Object.assign(new Error('quota'), { statusCode: 429, isRetryable: true });
        expect(
            isRetryable(Object.assign(new Error('retries exhausted'), { name: 'AI_RetryError', lastError: inner })),
        ).toBe(true);
    });
    it('does not retry permanent client errors', () => {
        expect(isRetryable(httpError(404))).toBe(false);
        expect(isRetryable(httpError(401))).toBe(false);
        expect(isRetryable(httpError(403))).toBe(false);
        expect(isRetryable(httpError(422))).toBe(false);
        expect(isRetryable(new PermanentError('closed'))).toBe(false);
        expect(isRetryable(new SupersededError('moved'))).toBe(false);
    });
});

describe('retryAfterMs', () => {
    it('reads retry-after seconds and rate-limit reset', () => {
        expect(retryAfterMs(httpError(429, { 'retry-after': '30' }))).toBe(30_000);
        expect(
            retryAfterMs(httpError(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1100' }), 1_000_000),
        ).toBe(100_000);
        expect(retryAfterMs(httpError(500))).toBeUndefined();
    });
    it("reads Google's hint from the error text and body", () => {
        const quota = Object.assign(
            new Error('You exceeded your current quota. Please retry in 21h34m47.677998009s.'),
            {
                statusCode: 429,
            },
        );
        expect(retryAfterMs(quota)).toBe(77_687_678); // 21h34m47.678s, rounded to ms
        const wrapped = Object.assign(new Error('Failed after 3 attempts'), {
            name: 'AI_RetryError',
            lastError: quota,
        });
        expect(retryAfterMs(wrapped)).toBeGreaterThan(21 * 3600 * 1000);
        expect(retryAfterMs(Object.assign(new Error('Please retry in 12.5s'), { statusCode: 429 }))).toBe(12_500);
        const body = Object.assign(new Error('quota'), { statusCode: 429, responseBody: '{"retryDelay": "30s"}' });
        expect(retryAfterMs(body)).toBe(30_000);
    });
});

describe('describeError', () => {
    it('is short and includes the status', () => {
        expect(describeError(httpError(502, {}, 'Bad gateway\nstack...'))).toBe('Bad gateway (HTTP 502)');
    });
});
