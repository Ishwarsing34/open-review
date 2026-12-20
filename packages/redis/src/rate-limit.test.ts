import Redis from 'ioredis';
import { afterAll, describe, expect, it } from 'vitest';
import { createRateLimiter } from './rate-limit.js';

const client = new Redis({ host: 'localhost', port: 6379, lazyConnect: true, maxRetriesPerRequest: 1 });
const up = await client.connect().then(
    () => true,
    () => false,
);

describe.skipIf(!up)('createRateLimiter (Redis)', () => {
    afterAll(() => client.quit());

    it('allows the bucket size, then asks callers to wait, then refills', async () => {
        const name = `test-${Date.now()}`;
        const limiter = createRateLimiter(client, name, 3); // 3/min = one token per 20 s
        expect(await limiter.tryAcquire()).toBe(0);
        expect(await limiter.tryAcquire()).toBe(0);
        expect(await limiter.tryAcquire()).toBe(0);
        const wait = await limiter.tryAcquire();
        expect(wait).toBeGreaterThan(15_000);
        expect(wait).toBeLessThanOrEqual(20_000);
        await client.del(`ratelimit:${name}`);
    });

    it('is shared across limiter instances with the same name', async () => {
        const name = `test-shared-${Date.now()}`;
        const a = createRateLimiter(client, name, 1);
        const b = createRateLimiter(client, name, 1);
        expect(await a.tryAcquire()).toBe(0);
        expect(await b.tryAcquire()).toBeGreaterThan(0);
        await client.del(`ratelimit:${name}`);
    });

    it('acquire paces callers to the configured rate', async () => {
        const name = `test-wait-${Date.now()}`;
        const fast = createRateLimiter(client, name, 600); // one token per 100 ms
        while ((await fast.tryAcquire()) === 0) {} // drain until the bucket says wait
        // Empty bucket at 10 tokens/s: five more tokens need at least ~4 refill intervals.
        const t = Date.now();
        for (let i = 0; i < 5; i++) await fast.acquire();
        expect(Date.now() - t).toBeGreaterThanOrEqual(350);
        await client.del(`ratelimit:${name}`);
    });
});
