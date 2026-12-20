import type { RedisOptions } from 'ioredis';

/**
 * Connection options for every Redis client in the system (ioredis, BullMQ, pub/sub), from the environment:
 * - `REDIS_URL`: `redis://[user:pass@]host:port[/db]`, or `rediss://` for TLS. Takes precedence.
 * - otherwise `REDIS_HOST` (default localhost) and `REDIS_PORT` (default 6379), plus optional `REDIS_PASSWORD`.
 * TLS certificates are verified unless `REDIS_TLS_INSECURE=true` (only for providers with self-signed certs).
 */
export function redisConnectionOptions(env: NodeJS.ProcessEnv = process.env): RedisOptions {
    const base: RedisOptions = { maxRetriesPerRequest: null }; // required by BullMQ workers
    if (env.REDIS_URL) {
        const url = new URL(env.REDIS_URL);
        const db = url.pathname.replace('/', '');
        return {
            ...base,
            host: url.hostname,
            port: url.port ? Number(url.port) : 6379,
            ...(url.username ? { username: decodeURIComponent(url.username) } : {}),
            ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
            ...(db ? { db: Number(db) } : {}),
            ...(url.protocol === 'rediss:'
                ? { tls: { servername: url.hostname, rejectUnauthorized: env.REDIS_TLS_INSECURE !== 'true' } }
                : {}),
        };
    }
    return {
        ...base,
        host: env.REDIS_HOST || 'localhost',
        port: Number(env.REDIS_PORT || 6379),
        ...(env.REDIS_PASSWORD ? { password: env.REDIS_PASSWORD } : {}),
    };
}
