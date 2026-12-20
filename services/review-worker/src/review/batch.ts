import { estimateTokens } from '@repo/ai';
import type { DiffFile } from '../diff/parse.js';
import { renderFile } from '../diff/render.js';

export interface Batch {
    files: DiffFile[];
    numberedDiff: string;
    tokens: number;
}

/**
 * Groups files so each LLM call stays under `budget` tokens. If everything fits, there is one batch.
 * Files keep their diff order; a file bigger than the budget gets a batch of its own.
 */
export function batchFiles(files: DiffFile[], budget = 60_000): Batch[] {
    const batches: Batch[] = [];
    let current: Batch = { files: [], numberedDiff: '', tokens: 0 };
    for (const file of files) {
        const rendered = renderFile(file);
        const tokens = estimateTokens(rendered);
        if (current.files.length > 0 && current.tokens + tokens > budget) {
            batches.push(current);
            current = { files: [], numberedDiff: '', tokens: 0 };
        }
        current.files.push(file);
        current.numberedDiff = current.numberedDiff ? `${current.numberedDiff}\n\n${rendered}` : rendered;
        current.tokens += tokens;
    }
    if (current.files.length > 0) batches.push(current);
    return batches;
}

/** Runs `fn` over items with at most `limit` in flight, keeping result order. */
export async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T, i: number) => Promise<R>) {
    const results = new Array<R>(items.length);
    let next = 0;
    const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (next < items.length) {
            const i = next++;
            results[i] = await fn(items[i] as T, i);
        }
    });
    await Promise.all(workers);
    return results;
}
