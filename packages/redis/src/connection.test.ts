import { describe, expect, it } from 'vitest';
import { redisConnectionOptions } from './connection.js';

describe('redisConnectionOptions', () => {
    it('defaults to localhost without TLS', () => {
        expect(redisConnectionOptions({})).toEqual({ maxRetriesPerRequest: null, host: 'localhost', port: 6379 });
    });
    it('uses REDIS_HOST/PORT/PASSWORD', () => {
        expect(redisConnectionOptions({ REDIS_HOST: 'redis', REDIS_PORT: '6380', REDIS_PASSWORD: 'pw' })).toMatchObject(
            {
                host: 'redis',
                port: 6380,
                password: 'pw',
            },
        );
    });
    it('plain redis:// URLs do not use TLS', () => {
        const o = redisConnectionOptions({ REDIS_URL: 'redis://redis:6379/2' });
        expect(o).toMatchObject({ host: 'redis', port: 6379, db: 2 });
        expect(o.tls).toBeUndefined();
    });
    it('rediss:// URLs use TLS with certificate checks and decoded credentials', () => {
        const o = redisConnectionOptions({ REDIS_URL: 'rediss://default:p%40ss@cache.example.com:6380' });
        expect(o).toMatchObject({ host: 'cache.example.com', port: 6380, username: 'default', password: 'p@ss' });
        expect(o.tls).toEqual({ servername: 'cache.example.com', rejectUnauthorized: true });
        expect(redisConnectionOptions({ REDIS_URL: 'rediss://h:1', REDIS_TLS_INSECURE: 'true' }).tls).toMatchObject({
            rejectUnauthorized: false,
        });
    });
});
