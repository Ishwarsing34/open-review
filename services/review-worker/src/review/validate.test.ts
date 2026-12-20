import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ReviewIssue } from '@repo/ai';
import { describe, expect, it } from 'vitest';
import { parseDiff } from '../diff/parse.js';
import { batchFiles, mapWithConcurrency } from './batch.js';
import { fingerprint } from './fingerprint.js';
import { bySeverity, findFile, quoteMatches, validateIssues } from './validate.js';

const files = parseDiff(readFileSync(join(__dirname, '../../../../fixtures/diffs/multi-file.diff'), 'utf8'));

const issue = (over: Partial<ReviewIssue>): ReviewIssue => ({
    path: 'src/cart.ts',
    line: 7,
    quote: 'const total = price * qty;',
    severity: 'warning',
    category: 'bug',
    title: 'Unused total',
    explanation: 'total is computed but never used',
    ...over,
});

describe('validateIssues', () => {
    it('keeps an issue whose line and quote match', () => {
        const { placed, unplaced } = validateIssues([issue({})], files);
        expect(unplaced).toEqual([]);
        expect(placed[0]).toMatchObject({ line: 7, codeAtLine: '    const total = price * qty;' });
        expect(placed[0]!.citedLine).toBeUndefined();
    });

    it('snaps a line that is off by a few to the quoted code in the same hunk', () => {
        const { placed } = validateIssues([issue({ line: 4 })], files);
        expect(placed[0]).toMatchObject({ line: 7, citedLine: 4 });
    });

    it('snaps an old-file line number (model cited L side) to the new line', () => {
        // In the old file the price line would be ~6; in the new file it is 6 as well, total is 7.
        const { placed } = validateIssues([issue({ line: 3, quote: 'const price = await db.price(sku);' })], files);
        expect(placed[0]).toMatchObject({ line: 6, citedLine: 3 });
    });

    it('finds the quoted code even when the cited line is outside every hunk', () => {
        const { placed } = validateIssues(
            [issue({ line: 120, quote: "db.query(`DELETE FROM cart WHERE id = '${cartId}'`)", category: 'security' })],
            files,
        );
        expect(placed[0]).toMatchObject({ line: 24, citedLine: 120 });
    });

    it('moves an issue to "other" when the cited line holds different code and the quote is nowhere', () => {
        const { placed, unplaced } = validateIssues(
            [issue({ line: 1, quote: 'something that is not in the diff at all()' })],
            files,
        );
        expect(placed).toEqual([]);
        expect(unplaced[0]!.reason).toBe('cited line does not contain the quoted code');
    });

    it('moves an issue to "other" when the line is outside the diff', () => {
        const { unplaced } = validateIssues([issue({ line: 15, quote: 'nothing like this exists here' })], files);
        expect(unplaced[0]!.reason).toBe('cited line is outside the diff');
    });

    it('moves issues on files outside the diff to "other"', () => {
        const { unplaced } = validateIssues([issue({ path: 'src/elsewhere.ts' })], files);
        expect(unplaced[0]!.reason).toBe('file is not part of the reviewed diff');
    });

    it('never places a comment on a removed-only line', () => {
        const { placed, unplaced } = validateIssues(
            [issue({ line: 3, quote: "import { legacy } from './legacy';" })],
            files,
        );
        expect(placed).toEqual([]);
        expect(unplaced).toHaveLength(1);
    });

    it('accepts an empty quote on a commentable line', () => {
        const { placed } = validateIssues([issue({ line: 6, quote: '' })], files);
        expect(placed[0]!.line).toBe(6);
    });

    it('normalizes path prefixes and drops duplicates', () => {
        const { placed, duplicatesDropped } = validateIssues(
            [issue({ path: './src/cart.ts' }), issue({ path: 'b/src/cart.ts' })],
            files,
        );
        expect(placed).toHaveLength(1);
        expect(placed[0]!.path).toBe('src/cart.ts');
        expect(duplicatesDropped).toBe(1);
    });
});

describe('quoteMatches / findFile', () => {
    it('is whitespace-insensitive and tolerates small differences', () => {
        expect(quoteMatches('const  total = price*qty;', '    const total = price * qty;')).toBe(true);
        expect(quoteMatches('price * qty', '    const total = price * qty;')).toBe(true);
        expect(quoteMatches('return db.insert', 'logger.info({ sku })')).toBe(false);
    });
    it('matches a unique path suffix', () => {
        expect(findFile('cart.ts', files)?.path).toBe('src/cart.ts');
        expect(findFile('format.ts', files)?.path).toBe('src/lib/format.ts');
    });
});

describe('fingerprint', () => {
    it('ignores whitespace and differs by category and path', () => {
        const a = fingerprint('a.ts', '  const x = 1;', 'bug');
        expect(fingerprint('a.ts', 'const   x = 1;', 'bug')).toBe(a);
        expect(fingerprint('a.ts', 'const x = 1;', 'security')).not.toBe(a);
        expect(fingerprint('b.ts', 'const x = 1;', 'bug')).not.toBe(a);
        expect(a).toMatch(/^[a-f0-9]{64}$/);
    });
});

describe('bySeverity', () => {
    it('orders critical, warning, suggestion', () => {
        const sorted = [
            { severity: 'suggestion' as const },
            { severity: 'critical' as const },
            { severity: 'warning' as const },
        ].sort(bySeverity);
        expect(sorted.map((s) => s.severity)).toEqual(['critical', 'warning', 'suggestion']);
    });
});

describe('batchFiles', () => {
    const reviewable = files.filter((f) => ['src/cart.ts', 'src/new-file.ts', 'src/lib/format.ts'].includes(f.path));
    it('uses one batch when everything fits', () => {
        const batches = batchFiles(reviewable, 60_000);
        expect(batches).toHaveLength(1);
        expect(batches[0]!.numberedDiff).toContain('### File: src/new-file.ts');
    });
    it('splits by token budget and keeps oversized files alone', () => {
        const batches = batchFiles(reviewable, 60);
        expect(batches.map((b) => b.files.map((f) => f.path))).toEqual([
            ['src/cart.ts'],
            ['src/new-file.ts'],
            ['src/lib/format.ts'],
        ]);
    });
    it('mapWithConcurrency keeps order and limits parallelism', async () => {
        let active = 0;
        let peak = 0;
        const out = await mapWithConcurrency([30, 10, 20, 5], 2, async (ms, i) => {
            active++;
            peak = Math.max(peak, active);
            await new Promise((r) => setTimeout(r, ms));
            active--;
            return i;
        });
        expect(out).toEqual([0, 1, 2, 3]);
        expect(peak).toBe(2);
    });
});
