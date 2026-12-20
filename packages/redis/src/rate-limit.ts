import type Redis from 'ioredis';

/**
 * Atomic token bucket. KEYS[1] = bucket key. ARGV = capacity, refill per ms, cost, now (ms).
 * Returns 0 when the tokens were taken, otherwise the milliseconds to wait before trying again.
 */
const TOKEN_BUCKET = `
local capacity = tonumber(ARGV[1])
local rate = tonumber(ARGV[2])
local cost = tonumber(ARGV[3])
local now = tonumber(ARGV[4])
local state = redis.call('HMGET', KEYS[1], 'tokens', 'ts')
local tokens = tonumber(state[1]) or capacity
local ts = tonumber(state[2]) or now
tokens = math.min(capacity, tokens + math.max(0, now - ts) * rate)
local wait = 0
if tokens >= cost then
  tokens = tokens - cost
else
  wait = math.ceil((cost - tokens) / rate)
end
redis.call('HSET', KEYS[1], 'tokens', tokens, 'ts', now)
redis.call('PEXPIRE', KEYS[1], math.ceil(capacity / rate) + 1000)
return wait
`;

export interface RateLimiter {
    /** Waits until `cost` requests are allowed, then takes them. */
    acquire(cost?: number): Promise<void>;
    /** Takes the tokens if available; returns the wait in ms otherwise (0 = taken). */
    tryAcquire(cost?: number): Promise<number>;
}

/**
 * A rate limiter shared by every process that uses the same Redis and name
 * (e.g. all indexers and review workers share one Gemini embedding quota).
 */
export function createRateLimiter(client: Redis, name: string, perMinute: number): RateLimiter {
    const key = `ratelimit:${name}`;
    const capacity = Math.max(1, perMinute);
    const ratePerMs = capacity / 60_000;
    const tryAcquire = async (cost = 1) =>
        Number(await client.eval(TOKEN_BUCKET, 1, key, capacity, ratePerMs, Math.min(cost, capacity), Date.now()));
    return {
        tryAcquire,
        async acquire(cost = 1) {
            for (;;) {
                const wait = await tryAcquire(cost);
                if (wait <= 0) return;
                await new Promise((resolve) => setTimeout(resolve, Math.min(wait, 60_000)));
            }
        },
    };
}
