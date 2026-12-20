import { describe, expect, it } from 'vitest';
import { chunkFile } from './chunk.js';
import { skipReason } from './filter.js';
import { planSync } from './plan.js';

describe('chunkFile', () => {
    const file = (n: number) => Array.from({ length: n }, (_, i) => (i % 10 === 4 ? '' : `line ${i + 1}`)).join('\n');

    it('keeps blank lines so line numbers are real', () => {
        const [only] = chunkFile('a\n\n\nb\n');
        expect(only).toEqual({ index: 0, content: 'a\n\n\nb', startLine: 1, endLine: 4 });
    });

    it('windows by 120 lines with 20 lines of overlap', () => {
        const chunks = chunkFile(file(300));
        expect(chunks.map((c) => [c.startLine, c.endLine])).toEqual([
            [1, 120],
            [101, 220],
            [201, 300],
        ]);
        expect(chunks[1]!.content.split('\n')[0]).toBe('line 101');
    });

    it('ends a window early at the character cap and truncates minified lines', () => {
        const long = `${'x'.repeat(100)}\n`.repeat(10);
        const chunks = chunkFile(long, { maxLines: 120, overlapLines: 2, maxChars: 350 });
        expect(chunks.every((c) => c.content.length <= 350)).toBe(true);
        expect(chunks[0]).toMatchObject({ startLine: 1, endLine: 3 });
        const minified = chunkFile('y'.repeat(10_000), { maxLines: 120, overlapLines: 20, maxChars: 6000 });
        expect(minified).toHaveLength(1);
        expect(minified[0]!.content).toHaveLength(6000);
    });

    it('skips empty, whitespace-only and binary content', () => {
        expect(chunkFile('')).toEqual([]);
        expect(chunkFile('\n\n   \n')).toEqual([]);
        expect(chunkFile('abc\u0000def')).toEqual([]);
    });

    it('handles CRLF', () => {
        expect(chunkFile('a\r\nb\r\n')[0]).toMatchObject({ content: 'a\nb', endLine: 2 });
    });
});

describe('skipReason', () => {
    it('filters from the tree alone', () => {
        expect(skipReason('src/app.ts', 1200)).toBeNull();
        expect(skipReason('pnpm-lock.yaml', 10)).toBe('lockfile or system file');
        expect(skipReason('web/node_modules/x/index.js', 10)).toBe('excluded directory');
        expect(skipReason('assets/logo.png', 10)).toBe('excluded extension');
        expect(skipReason('data/big.ts', 300 * 1024)).toBe('too large');
        expect(skipReason('dist.ts', 10)).toBeNull(); // only directories named dist are excluded
    });
});

describe('planSync', () => {
    const known = [
        { id: '1', path: 'same.ts', hash: 's1', status: 'indexed' },
        { id: '2', path: 'changed.ts', hash: 'old', status: 'indexed' },
        { id: '3', path: 'failed.ts', hash: 'f1', status: 'failed' },
        { id: '4', path: 'deleted.ts', hash: 'd1', status: 'indexed' },
        { id: '5', path: 'pending.ts', hash: '', status: 'pending' },
    ];
    it('indexes new, changed, failed and pending files and removes vanished ones', () => {
        const plan = planSync(
            [
                { path: 'same.ts', sha: 's1' },
                { path: 'changed.ts', sha: 'new' },
                { path: 'failed.ts', sha: 'f1' },
                { path: 'pending.ts', sha: 'p1' },
                { path: 'added.ts', sha: 'a1' },
            ],
            known,
        );
        expect(plan.index.map((f) => f.path)).toEqual(['changed.ts', 'failed.ts', 'pending.ts', 'added.ts']);
        expect(plan.remove.map((k) => k.path)).toEqual(['deleted.ts']);
        expect(plan.unchanged).toBe(1);
    });
});
