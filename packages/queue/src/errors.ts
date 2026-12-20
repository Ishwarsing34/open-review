/** Retry classification shared by every worker. */

/** A failure that retrying cannot fix (PR deleted, app uninstalled, ...). */
export class PermanentError extends Error {
    override name = 'PermanentError';
}

const NETWORK_CODES = new Set([
    'ECONNRESET',
    'ECONNREFUSED',
    'ETIMEDOUT',
    'EPIPE',
    'ENOTFOUND',
    'EAI_AGAIN',
    'ENETUNREACH',
    'UND_ERR_SOCKET',
    'UND_ERR_CONNECT_TIMEOUT',
]);

interface ErrorLike {
    name?: string;
    message?: string;
    status?: number;
    statusCode?: number;
    code?: string;
    isRetryable?: boolean;
    cause?: unknown;
    lastError?: unknown;
    errors?: unknown[];
    response?: { headers?: Record<string, string | number | undefined> };
    responseHeaders?: Record<string, string>;
}

const asErr = (e: unknown): ErrorLike => (e && typeof e === 'object' ? (e as ErrorLike) : {});

function statusOf(e: ErrorLike): number | undefined {
    return e.status ?? e.statusCode;
}

function headersOf(e: ErrorLike): Record<string, string | number | undefined> {
    return { ...(e.responseHeaders ?? {}), ...(e.response?.headers ?? {}) };
}

/** GitHub signals secondary/primary rate limits with 403 plus these headers. */
function isGitHubRateLimit(e: ErrorLike): boolean {
    const h = headersOf(e);
    return (
        statusOf(e) === 403 &&
        (String(h['x-ratelimit-remaining']) === '0' ||
            h['retry-after'] !== undefined ||
            /rate limit/i.test(e.message ?? ''))
    );
}

/** The innermost error worth classifying (AI SDK wraps provider errors in RetryError). */
function unwrap(error: unknown): ErrorLike {
    let e = asErr(error);
    for (let i = 0; i < 5; i++) {
        if (e.name === 'AI_RetryError' && e.lastError) e = asErr(e.lastError);
        else break;
    }
    return e;
}

export function isRetryable(error: unknown): boolean {
    if (error instanceof PermanentError) return false;
    const e = unwrap(error);
    const status = statusOf(e);

    if (e.code && NETWORK_CODES.has(e.code)) return true;
    if (asErr(e.cause).code && NETWORK_CODES.has(asErr(e.cause).code as string)) return true;
    if (/fetch failed|socket hang up|network/i.test(e.message ?? '')) return true;
    if (status === 429 || status === 408) return true;
    if (status !== undefined && status >= 500) return true;
    if (isGitHubRateLimit(e)) return true;
    if (e.isRetryable === true) return true;
    if (e.name === 'ReviewOutputError') return true; // the model may well answer correctly next time
    if (status !== undefined && status >= 400) return false; // 401/403/404/422: retrying won't help
    if (e.isRetryable === false) return false;
    // Unknown errors (DB hiccups, timeouts, bugs): retry; attempts are bounded.
    return true;
}

/** Milliseconds the provider asked us to wait, if it said so. */
export function retryAfterMs(error: unknown, now = Date.now()): number | undefined {
    const e = unwrap(error);
    const h = headersOf(e);
    const retryAfter = h['retry-after'];
    if (retryAfter !== undefined) {
        const seconds = Number(retryAfter);
        if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
        const date = Date.parse(String(retryAfter));
        if (!Number.isNaN(date)) return Math.max(0, date - now);
    }
    if (String(h['x-ratelimit-remaining']) === '0' && h['x-ratelimit-reset'] !== undefined) {
        return Math.max(0, Number(h['x-ratelimit-reset']) * 1000 - now);
    }
    // Google puts the hint in the body: "Please retry in 21h34m47.6s" and RetryInfo "retryDelay": "77687s".
    const text = `${e.message ?? ''}\n${(e as { responseBody?: string }).responseBody ?? ''}`;
    const human = /retry in\s+(?:(\d+)h)?\s*(?:(\d+)m(?!s))?\s*(?:([\d.]+)s)?/i.exec(text);
    if (human && (human[1] || human[2] || human[3])) {
        return Math.round((Number(human[1] ?? 0) * 3600 + Number(human[2] ?? 0) * 60 + Number(human[3] ?? 0)) * 1000);
    }
    const delay = /"retryDelay"\s*:\s*"([\d.]+)s"/.exec(text);
    if (delay) return Math.round(Number(delay[1]) * 1000);
    return undefined;
}

/** Short, log- and user-safe description (no payloads, no tokens). */
export function describeError(error: unknown): string {
    const e = unwrap(error);
    const status = statusOf(e);
    const message = (e.message ?? String(error)).split('\n')[0]?.slice(0, 300) ?? 'unknown error';
    return status ? `${message} (HTTP ${status})` : message;
}
