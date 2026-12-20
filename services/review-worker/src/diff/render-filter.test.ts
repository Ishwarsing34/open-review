import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { filterFiles, globToRegExp, skipReason } from './filter.js';
import { parseDiff } from './parse.js';
import { renderFile, renderNumberedDiff } from './render.js';

const files = parseDiff(readFileSync(join(__dirname, '../../../../fixtures/diffs/multi-file.diff'), 'utf8'));
const byPath = (p: string) => files.find((f) => f.path === p)!;

describe('renderFile', () => {
    it('prefixes every line with its real number and side', () => {
        const out = renderFile(byPath('src/cart.ts'));
        expect(out.split('\n').slice(0, 8)).toEqual([
            '### File: src/cart.ts (modified, +6 -3)',
            '@@ -1,8 +1,9 @@',
            "R    1 |   import { db } from './db';",
            "L    2 | - import { log } from './log';",
            "L    3 | - import { legacy } from './legacy';",
            "R    2 | + import { logger } from './logger';",
            expect.stringMatching(/^R {4}3 \| {3}$/),
            'R    4 |   export async function addItem(cartId: string, sku: string, qty: number) {',
        ]);
    });

    it('mentions renames', () => {
        expect(renderFile(byPath('src/lib/format.ts'))).toContain('renamed from src/utils/format.ts');
    });

    it('joins files with blank lines', () => {
        const out = renderNumberedDiff([byPath('src/cart.ts'), byPath('src/new-file.ts')]);
        expect(out).toContain('\n\n### File: src/new-file.ts');
    });
});

describe('filterFiles', () => {
    it('drops lockfiles, binaries, deleted files and pure renames', () => {
        const { reviewable, skipped } = filterFiles(files);
        expect(reviewable.map((f) => f.path)).toEqual(['src/cart.ts', 'src/new-file.ts', 'src/lib/format.ts']);
        expect(Object.fromEntries(skipped.map((s) => [s.path, s.reason]))).toEqual({
            'src/old.ts': 'deleted',
            'assets/logo.png': 'binary file',
            'pnpm-lock.yaml': 'lockfile',
            'docs/renamed doc.md': 'renamed without changes',
        });
    });

    it('enforces the per-file size and file-count limits', () => {
        const opts = { maxChangedLinesPerFile: 5, maxFiles: 1 };
        expect(skipReason(byPath('src/cart.ts'), opts)).toMatch(/^too large \(9 changed lines/);
        const { reviewable, skipped } = filterFiles([byPath('src/new-file.ts'), byPath('src/lib/format.ts')], opts);
        expect(reviewable).toHaveLength(1);
        expect(skipped[0]!.reason).toBe('over the 1-file limit');
    });

    it('skips generated and vendored paths', () => {
        const fake = { ...byPath('src/new-file.ts') };
        for (const p of ['dist/index.js', 'web/app.min.js', 'src/__generated__/schema.ts', 'vendor/lib/x.go']) {
            expect(skipReason({ ...fake, path: p })).toBe('generated or vendored code');
        }
    });

    it('supports ignore globs', () => {
        expect(globToRegExp('docs/**').test('docs/a/b.md')).toBe(true);
        expect(globToRegExp('*.md').test('docs/a.md')).toBe(false);
        expect(globToRegExp('**/*.md').test('docs/a.md')).toBe(true);
        expect(
            skipReason(byPath('src/new-file.ts'), { maxChangedLinesPerFile: 100, maxFiles: 10, ignore: ['src/**'] }),
        ).toBe('ignored by configuration');
    });
});
