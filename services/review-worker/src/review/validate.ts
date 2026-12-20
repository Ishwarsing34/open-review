import type { ReviewIssue } from '@repo/ai';
import type { DiffFile } from '../diff/parse.js';

export interface PlacedIssue extends ReviewIssue {
    /** Validated new-file line (a RIGHT-side line present in the diff). */
    line: number;
    /** The line number the model cited, when we moved the comment. */
    citedLine?: number;
    /** The actual code on `line`, from the diff. Used for fingerprints. */
    codeAtLine: string;
}

export interface UnplacedIssue extends ReviewIssue {
    reason: string;
}

export interface ValidationResult {
    placed: PlacedIssue[];
    unplaced: UnplacedIssue[];
    duplicatesDropped: number;
}

export const normalizeCode = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Levenshtein distance, two-row version (lines are short). */
function editDistance(a: string, b: string): number {
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
        const cur = [i];
        for (let j = 1; j <= b.length; j++) {
            cur[j] = Math.min(
                (prev[j] as number) + 1,
                (cur[j - 1] as number) + 1,
                (prev[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1),
            );
        }
        prev = cur;
    }
    return prev[b.length] as number;
}

/**
 * True when `quote` is the code on the line: equal ignoring whitespace, a substantial substring of it
 * (the model quoted part of the line), or nearly identical (≥ 85% similar, for small copy slips).
 * Deliberately strict: `import { legacy }…` must not match `import { logger }…`.
 */
export function quoteMatches(quote: string, code: string): boolean {
    const q = quote.replace(/\s+/g, '');
    const c = code.replace(/\s+/g, '');
    if (!q) return true;
    if (!c) return false;
    if (q === c) return true;
    if (q.length >= 8 && c.includes(q)) return true;
    if (c.length >= 8 && q.includes(c) && c.length / q.length >= 0.6) return true;
    const longest = Math.max(q.length, c.length);
    if (Math.abs(q.length - c.length) / longest > 0.15) return false;
    return 1 - editDistance(q.slice(0, 400), c.slice(0, 400)) / Math.min(longest, 400) >= 0.85;
}

const cleanPath = (p: string) =>
    p
        .trim()
        .replace(/^\.\//, '')
        .replace(/^[ab]\//, '');

export function findFile(path: string, files: DiffFile[]): DiffFile | undefined {
    const wanted = cleanPath(path);
    const exact = files.find((f) => f.path === wanted);
    if (exact) return exact;
    const bySuffix = files.filter((f) => f.path.endsWith(`/${wanted}`) || wanted.endsWith(`/${f.path}`));
    return bySuffix.length === 1 ? bySuffix[0] : undefined;
}

interface RightLine {
    newLine: number;
    content: string;
    hunk: number;
    added: boolean;
}

function rightLines(file: DiffFile): RightLine[] {
    const out: RightLine[] = [];
    file.hunks.forEach((h, hunk) => {
        for (const l of h.lines) {
            if (l.newLine !== null) out.push({ newLine: l.newLine, content: l.content, hunk, added: l.type === 'add' });
        }
    });
    return out;
}

/** Closest line (to `target`) whose content matches the quote; prefers the given hunk, then added lines. */
function snap(lines: RightLine[], quote: string, target: number, hunk: number | undefined): RightLine | undefined {
    const candidates = lines.filter((l) => normalizeCode(l.content) && quoteMatches(quote, l.content));
    if (candidates.length === 0) return undefined;
    const score = (l: RightLine) =>
        (hunk !== undefined && l.hunk !== hunk ? 100_000 : 0) + Math.abs(l.newLine - target) * 2 + (l.added ? 0 : 1);
    return candidates.sort((a, b) => score(a) - score(b))[0];
}

/** Hunk index whose new-file range contains (or is nearest to) `line`. */
function nearestHunk(file: DiffFile, line: number): number | undefined {
    let best: number | undefined;
    let bestDist = Number.POSITIVE_INFINITY;
    file.hunks.forEach((h, i) => {
        const start = h.newStart;
        const end = h.newStart + Math.max(h.newLines - 1, 0);
        const dist = line < start ? start - line : line > end ? line - end : 0;
        if (dist < bestDist) {
            bestDist = dist;
            best = i;
        }
    });
    return best;
}

/**
 * Keeps an issue inline only if it lands on a commentable RIGHT-side line of the diff and that line holds
 * the code the model quoted. Lines that are off by a few are snapped to the matching line; everything else
 * becomes an "other observation" for the summary.
 */
export function validateIssues(issues: ReviewIssue[], files: DiffFile[]): ValidationResult {
    const placed: PlacedIssue[] = [];
    const unplaced: UnplacedIssue[] = [];
    const seen = new Set<string>();
    let duplicatesDropped = 0;
    const linesByFile = new Map<DiffFile, RightLine[]>();

    for (const issue of issues) {
        const file = findFile(issue.path, files);
        if (!file) {
            unplaced.push({ ...issue, reason: 'file is not part of the reviewed diff' });
            continue;
        }
        let lines = linesByFile.get(file);
        if (!lines) {
            lines = rightLines(file);
            linesByFile.set(file, lines);
        }

        const atLine = lines.find((l) => l.newLine === issue.line);
        let target: RightLine | undefined;
        if (atLine && quoteMatches(issue.quote, atLine.content)) target = atLine;
        else target = snap(lines, issue.quote, issue.line, atLine?.hunk ?? nearestHunk(file, issue.line));

        if (!target) {
            unplaced.push({
                ...issue,
                path: file.path,
                reason: atLine ? 'cited line does not contain the quoted code' : 'cited line is outside the diff',
            });
            continue;
        }

        const key = `${file.path}:${target.newLine}:${issue.category}:${normalizeCode(issue.title).toLowerCase()}`;
        if (seen.has(key)) {
            duplicatesDropped++;
            continue;
        }
        seen.add(key);

        placed.push({
            ...issue,
            path: file.path,
            line: target.newLine,
            codeAtLine: target.content,
            ...(target.newLine !== issue.line ? { citedLine: issue.line } : {}),
        });
    }
    return { placed, unplaced, duplicatesDropped };
}

const SEVERITY_RANK = { critical: 0, warning: 1, suggestion: 2 } as const;

export const bySeverity = <T extends { severity: keyof typeof SEVERITY_RANK }>(a: T, b: T) =>
    SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
