import Redis from 'ioredis';
import { redisConnectionOptions } from './connection.js';

export const redis = new Redis(redisConnectionOptions());

/** A dedicated connection: a subscribed client cannot run other commands. */
export const createPubSub = (): Redis => new Redis(redisConnectionOptions());

export type { Redis };
export * from './connection.js';
export * from './rate-limit.js';
