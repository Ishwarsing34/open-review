import { describe, expect, it } from 'vitest';
import { classifyOpenComments, pathsNeedingContent, type TrackedComment } from './lifecycle.js';
import { decideScope } from './scope.js';

describe('decideScope', () => {
    it('reviews everything the first time', () => {
        expect(decideScope(undefined, undefined)).toEqual({
            kind: 'full',
            reason: 'first review of this pull request',
        });
    });
    it('reviews only new commits on a normal push', () => {
        expect(decideScope('abc', { status: 'ahead', filesChanged: 3 })).toEqual({
            kind: 'incremental',
            baseSha: 'abc',
        });
        expect(decideScope('abc', { status: 'identical', filesChanged: 0 })).toEqual({
            kind: 'incremental',
            baseSha: 'abc',
        });
    });
    it('falls back to full after force-push, rebase, a missing commit or a huge push', () => {
        expect(decideScope('abc', { status: 'diverged', filesChanged: 1 }).kind).toBe('full');
        expect(decideScope('abc', { status: 'behind', filesChanged: 0 }).kind).toBe('full');
        expect(decideScope('abc', 'missing').kind).toBe('full');
        expect(decideScope('abc', { status: 'ahead', filesChanged: 301 })).toEqual({
            kind: 'full',
            reason: 'more than 300 files changed since the last review',
        });
        expect(decideScope('abc', { status: 'ahead', filesChanged: Number.POSITIVE_INFINITY }).kind).toBe('full');
    });
});

describe('classifyOpenComments', () => {
    const c = (id: string, path: string, code: string, fingerprint = `fp-${id}`): TrackedComment => ({
        id,
        path,
        code,
        fingerprint,
    });
    const open = [
        c('fixed', 'a.ts', 'eval(input)'),
        c('still', 'a.ts', '  const x = y as any;'),
        c('seen', 'a.ts', 'whatever', 'fp-seen'),
        c('untouched', 'b.ts', 'risky()'),
        c('gone-file', 'removed.ts', 'x()'),
        c('deleted-at-head', 'c.ts', 'y()'),
        c('legacy', 'a.ts', ''),
        c('unknown', 'd.ts', 'z()'),
    ];
    const base = {
        seen: new Set(['fp-seen']),
        prPaths: new Set(['a.ts', 'b.ts', 'c.ts', 'd.ts']),
        touchedPaths: new Set(['a.ts', 'c.ts', 'd.ts']),
    };

    it('resolves only when the file was touched and the flagged code is gone', () => {
        const headContent = new Map<string, string | null>([
            ['a.ts', 'const x  =  y as any;\nsafe(input)\n'],
            ['c.ts', null],
        ]);
        const r = classifyOpenComments(open, { ...base, headContent });
        expect(r.resolve.map((x) => x.id)).toEqual(['fixed']);
        expect(r.outdated.map((x) => x.id).sort()).toEqual(['deleted-at-head', 'gone-file']);
        expect(r.keep.map((x) => x.id).sort()).toEqual(['legacy', 'seen', 'still', 'unknown', 'untouched']);
    });

    it('asks only for the content it needs', () => {
        expect(pathsNeedingContent(open, base).sort()).toEqual(['a.ts', 'c.ts', 'd.ts']);
    });
});

describe('selectMatches (context)', async () => {
    const { selectMatches } = await import('../context/retrieve.js');
    it('dedupes by chunk, keeps the best score, drops files the PR changes', () => {
        const m = (id: string, path: string, chunkId: string, score: number) => ({
            id,
            score,
            metadata: { path, chunkId },
        });
        const out = selectMatches(
            [
                [m('1', 'lib/a.ts', 'c1', 0.5), m('2', 'src/changed.ts', 'c2', 0.99)],
                [
                    m('1', 'lib/a.ts', 'c1', 0.8),
                    m('3', 'lib/b.ts', 'c3', 0.6),
                    { id: '4', score: 0.9, metadata: { path: 'old.ts' } },
                ],
            ],
            new Set(['src/changed.ts']),
        );
        expect(out).toEqual([
            { path: 'lib/a.ts', chunkId: 'c1', score: 0.8 },
            { path: 'lib/b.ts', chunkId: 'c3', score: 0.6 },
        ]);
    });
});
