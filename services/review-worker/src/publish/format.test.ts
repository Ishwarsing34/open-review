import { describe, expect, it } from 'vitest';
import type { PlacedIssue } from '../review/validate.js';
import {
    annotationsFor,
    checkOutput,
    chunk,
    conclusionFor,
    failedCheckOutput,
    inlineCommentBody,
    SUMMARY_MARKER,
    sanitize,
    stripFences,
    summaryBody,
} from './format.js';

const placed = (over: Partial<PlacedIssue> = {}): PlacedIssue => ({
    path: 'src/cart.ts',
    line: 24,
    quote: 'db.query(...)',
    codeAtLine: 'db.query(...)',
    severity: 'critical',
    category: 'security',
    title: 'SQL injection',
    explanation: 'cartId is interpolated into SQL.',
    suggestedFix: '```ts\ndb.query("DELETE FROM cart WHERE id = $1", [cartId])\n```',
    ...over,
});

describe('conclusionFor', () => {
    it('maps severities to a check conclusion', () => {
        expect(conclusionFor({ critical: 1, warning: 3, suggestion: 0 })).toBe('failure');
        expect(conclusionFor({ critical: 0, warning: 1, suggestion: 5 })).toBe('neutral');
        expect(conclusionFor({ critical: 0, warning: 0, suggestion: 2 })).toBe('success');
        expect(conclusionFor({ critical: 0, warning: 0, suggestion: 0 })).toBe('success');
    });
    it('titles', () => {
        expect(checkOutput({ critical: 0, warning: 0, suggestion: 0 }, '').title).toBe('No issues found');
        expect(checkOutput({ critical: 1, warning: 1, suggestion: 2 }, 's').title).toBe(
            '1 critical, 1 warning, 2 suggestions',
        );
        expect(failedCheckOutput('Gemini quota exceeded').title).toBe('ReviewPilot could not complete the review');
        expect(failedCheckOutput('Gemini quota exceeded').summary).toContain('Gemini quota exceeded');
    });
});

describe('inlineCommentBody', () => {
    it('renders severity, fix without nested fences, and the fingerprint marker', () => {
        const body = inlineCommentBody(placed(), 'a'.repeat(64));
        expect(body).toContain('🔴 **Critical** · security — SQL injection');
        expect(body).toContain('```ts\ndb.query("DELETE FROM cart WHERE id = $1", [cartId])\n```');
        expect(body.match(/```/g)).toHaveLength(2);
        expect(body).toContain(`<!-- reviewpilot:fp:${'a'.repeat(64)} -->`);
    });
    it('uses a longer fence when the fix itself contains backticks', () => {
        const body = inlineCommentBody(
            placed({ suggestedFix: 'const s = `a ${b}`;\nconst t = ```x```;' }),
            'b'.repeat(64),
        );
        expect(body).toContain('````ts\n');
    });
});

describe('summaryBody', () => {
    const base = {
        headSha: 'abcdef1234567890',
        summary: 'Adds a cart.',
        walkthrough: [{ path: 'src/cart.ts', change: 'adds | pipes' }],
        inline: [placed()],
        other: [{ ...placed({ severity: 'warning', title: 'Elsewhere' }), reason: 'outside diff' }],
        skipped: [{ path: 'pnpm-lock.yaml', reason: 'lockfile' }],
        filesReviewed: 1,
    };
    it('starts with the sticky marker and includes every section', () => {
        const body = summaryBody({ ...base, contextNote: 'Codebase context was skipped.' });
        expect(body.startsWith(SUMMARY_MARKER)).toBe(true);
        expect(body).toContain('| 1 | 1 | 0 | 1 |');
        expect(body).toContain('adds \\| pipes');
        expect(body).toContain('### Other observations');
        expect(body).toContain('`pnpm-lock.yaml`: lockfile');
        expect(body).toContain('> Codebase context was skipped.');
        expect(body).toContain('Reviewed commit `abcdef1`');
    });
    it('says when nothing was found', () => {
        expect(summaryBody({ ...base, inline: [], other: [] })).toContain('**No issues found** in 1 reviewed file.');
    });
    it('model text cannot inject our markers', () => {
        const body = summaryBody({ ...base, summary: `evil ${SUMMARY_MARKER}` });
        expect(body.split(SUMMARY_MARKER)).toHaveLength(2);
        expect(sanitize('x <!-- reviewpilot:fp:abc --> y')).toBe('x  y');
    });
});

describe('annotations', () => {
    it('come only from validated issues and batch by 50', () => {
        const anns = annotationsFor([placed(), placed({ severity: 'suggestion', line: 3 })]);
        expect(anns).toEqual([
            expect.objectContaining({ path: 'src/cart.ts', start_line: 24, end_line: 24, annotation_level: 'failure' }),
            expect.objectContaining({ start_line: 3, annotation_level: 'notice' }),
        ]);
        expect(
            chunk(
                Array.from({ length: 120 }, (_, i) => i),
                50,
            ).map((c) => c.length),
        ).toEqual([50, 50, 20]);
    });
    it('stripFences', () => {
        expect(stripFences('```js\nfoo()\n```')).toBe('foo()');
        expect(stripFences('foo()')).toBe('foo()');
    });
});

describe('summaryBody with scope and progress', () => {
    const base = {
        headSha: 'bbbbbbb1234',
        summary: 'Fixes SQL.',
        walkthrough: [],
        inline: [],
        other: [],
        skipped: [],
        filesReviewed: 1,
    };
    const progress = {
        open: { critical: 0, warning: 2, suggestion: 1 },
        resolvedTotal: 3,
        resolvedThisRun: 1,
        newThisRun: 1,
    };

    it('shows the push range, this push, and cumulative open issues', () => {
        const body = summaryBody({ ...base, scope: { kind: 'incremental', baseSha: 'aaaaaaa999' }, progress });
        expect(body).toContain('### Changes since last review (`aaaaaaa` → `bbbbbbb`)');
        expect(body).toContain('This push: **1 new issue**, **1 resolved** in 1 reviewed file.');
        expect(body).toContain('| 0 | 2 | 1 | 3 |');
    });
    it('explains a full re-review', () => {
        const body = summaryBody({ ...base, scope: { kind: 'full', fullReason: 'history was rewritten' }, progress });
        expect(body).toContain('> Full review: history was rewritten.');
        expect(body).not.toContain('This push:');
    });
    it('celebrates when everything is resolved', () => {
        const body = summaryBody({
            ...base,
            progress: { ...progress, open: { critical: 0, warning: 0, suggestion: 0 } },
        });
        expect(body).toContain('**No open issues.** 3 issues resolved so far.');
    });
});
