import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { commentableLines, parseDiff, unquotePath } from './parse.js';

const fixture = readFileSync(join(__dirname, '../../../../fixtures/diffs/multi-file.diff'), 'utf8');

describe('parseDiff', () => {
    const files = parseDiff(fixture);
    const byPath = (p: string) => files.find((f) => f.path === p)!;

    it('finds every file with its status', () => {
        expect(files.map((f) => [f.path, f.status])).toEqual([
            ['src/cart.ts', 'modified'],
            ['src/new-file.ts', 'added'],
            ['src/old.ts', 'deleted'],
            ['src/lib/format.ts', 'renamed'],
            ['assets/logo.png', 'modified'],
            ['pnpm-lock.yaml', 'modified'],
            ['docs/renamed doc.md', 'renamed'],
        ]);
        expect(byPath('src/lib/format.ts').oldPath).toBe('src/utils/format.ts');
        expect(byPath('docs/renamed doc.md').oldPath).toBe('docs/only rename.md');
        expect(byPath('assets/logo.png').binary).toBe(true);
    });

    it('numbers new-file lines correctly after removed lines', () => {
        const cart = byPath('src/cart.ts');
        const added = cart.hunks.flatMap((h) => h.lines.filter((l) => l.type === 'add'));
        expect(added.map((l) => [l.newLine, l.content.trim()])).toEqual([
            [2, "import { logger } from './logger';"],
            [5, "logger.info({ sku }, 'adding');"],
            [6, 'const price = await db.price(sku);'],
            [7, 'const total = price * qty;'],
            [24, "export const clear = (cartId: string) => db.query(`DELETE FROM cart WHERE id = '${cartId}'`);"],
            [25, ''],
        ]);
        const removed = cart.hunks.flatMap((h) => h.lines.filter((l) => l.type === 'del'));
        expect(removed.map((l) => l.oldLine)).toEqual([2, 3, 6]);
        expect(cart.additions).toBe(6);
        expect(cart.deletions).toBe(3);
    });

    it('tracks context lines on both sides', () => {
        const ret = byPath('src/cart.ts').hunks[0]!.lines.find((l) => l.content.includes('db.insert'))!;
        expect(ret).toMatchObject({ type: 'context', oldLine: 7, newLine: 8 });
        const end = byPath('src/cart.ts').hunks[1]!.lines.at(-1)!;
        expect(end).toMatchObject({ type: 'context', oldLine: 23, newLine: 26 });
    });

    it('ignores "no newline" markers', () => {
        const f = byPath('src/new-file.ts');
        expect(f.hunks[0]!.lines).toHaveLength(3);
        expect(f.hunks[0]!.lines.map((l) => l.newLine)).toEqual([1, 2, 3]);
    });

    it('commentable lines are added and context lines only', () => {
        const lines = commentableLines(byPath('src/cart.ts'));
        expect([...lines].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 21, 22, 23, 24, 25, 26]);
        expect(commentableLines(byPath('src/old.ts')).size).toBe(0);
    });

    it('treats "--- " / "+++ " inside a hunk as content, not headers', () => {
        const diff = [
            'diff --git a/a.md b/a.md',
            '--- a/a.md',
            '+++ b/a.md',
            '@@ -1,2 +1,2 @@',
            '--- old heading',
            '+++ new heading',
            ' same',
        ].join('\n');
        const [f] = parseDiff(diff);
        expect(f!.path).toBe('a.md');
        expect(f!.hunks[0]!.lines.map((l) => [l.type, l.content])).toEqual([
            ['del', '-- old heading'],
            ['add', '++ new heading'],
            ['context', 'same'],
        ]);
    });

    it('handles CRLF and hunks without counts', () => {
        const diff = 'diff --git a/x b/x\r\n--- a/x\r\n+++ b/x\r\n@@ -3 +3 @@\r\n-a\r\n+b\r\n';
        const [f] = parseDiff(diff);
        expect(f!.hunks[0]!.lines).toEqual([
            { type: 'del', content: 'a', oldLine: 3, newLine: null },
            { type: 'add', content: 'b', oldLine: null, newLine: 3 },
        ]);
    });

    it('returns [] for an empty diff', () => {
        expect(parseDiff('')).toEqual([]);
    });
});

describe('unquotePath', () => {
    it('decodes git C-style quoting', () => {
        expect(unquotePath('"a/caf\\303\\251.ts"')).toBe('a/café.ts');
        expect(unquotePath('"tab\\there"')).toBe('tab\there');
        expect(unquotePath('plain/path.ts')).toBe('plain/path.ts');
    });
});
