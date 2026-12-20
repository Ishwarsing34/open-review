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

const tokens = (s: string) => new Set(s.toLowerCase().match(/[a-z0-9_$]+/g) ?? []);

/** True when `quote` plausibly describes `code` (exact, contained, or mostly the same tokens). */
export function quoteMatches(quote: string, code: string): boolean {
    const q = normalizeCode(quote);
    const c = normalizeCode(code);
    if (!q) return true;
    if (!c) return false;
    if (q === c) return true;
    const shorter = q.length < c.length ? q : c;
    const longer = q.length < c.length ? c : q;
    if (shorter.length >= 8 && longer.includes(shorter)) return true;
    const a = tokens(q);
    const b = tokens(c);
    if (a.size === 0 || b.size === 0) return false;
    let common = 0;
    for (const t of a) if (b.has(t)) common++;
    return common / Math.max(a.size, b.size) >= 0.6;
}

const cleanPath = (p: string) => p.trim().replace(/^\.\//, '').replace(/^[ab]\//, '');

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
