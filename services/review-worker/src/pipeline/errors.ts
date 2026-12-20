import { PermanentError } from '@repo/queue';

export { describeError, isRetryable, PermanentError, retryAfterMs } from '@repo/queue';

/** Thrown when a newer commit was pushed; the run stops without failing (never retried). */
export class SupersededError extends PermanentError {
    override name = 'SupersededError';
}
