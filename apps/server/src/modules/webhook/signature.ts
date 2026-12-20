import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Verifies GitHub's X-Hub-Signature-256 over the RAW request bytes.
 * Never throws: malformed or missing signatures are simply invalid.
 */
export function verifySignature(rawBody: Buffer, signatureHeader: string | undefined, secret: string): boolean {
    if (!signatureHeader?.startsWith('sha256=')) return false;
    const expected = Buffer.from(`sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`, 'utf8');
    const received = Buffer.from(signatureHeader, 'utf8');
    if (received.length !== expected.length) return false;
    return timingSafeEqual(received, expected);
}
