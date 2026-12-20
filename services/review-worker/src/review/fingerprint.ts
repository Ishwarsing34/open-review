import { createHash } from 'node:crypto';
import { normalizeCode } from './validate.js';

/**
 * Stable identity of a finding across runs: independent of the AI's wording and of line moves.
 * sha256(path + normalized code on the commented line + category)
 */
export function fingerprint(path: string, code: string, category: string): string {
    return createHash('sha256')
        .update(`${path}\n${normalizeCode(code)}\n${category}`)
        .digest('hex');
}
