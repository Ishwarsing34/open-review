import type { ReviewIssue } from '@repo/ai';
import type { SkippedFile } from '../diff/filter.js';
import type { PlacedIssue, UnplacedIssue } from '../review/validate.js';

export const SUMMARY_MARKER = '<!-- reviewpilot:summary -->';
export const CHECK_NAME = 'ReviewPilot';
export const MAX_INLINE_COMMENTS = 50;
export const MAX_ANNOTATIONS_PER_REQUEST = 50;
/** GitHub rejects comment bodies over 65,536 characters. */
const MAX_BODY = 60_000;

const SEVERITY_ICON = { critical: '🔴', warning: '🟡', suggestion: '🔵' } as const;
const SEVERITY_LABEL = { critical: 'Critical', warning: 'Warning', suggestion: 'Suggestion' } as const;

const LANGUAGE_BY_EXT: Record<string, string> = {
    ts: 'ts',
    tsx: 'tsx',
    js: 'js',
    jsx: 'jsx',
    mjs: 'js',
    cjs: 'js',
    py: 'python',
    go: 'go',
    rs: 'rust',
    java: 'java',
    kt: 'kotlin',
    rb: 'ruby',
    php: 'php',
    cs: 'csharp',
    cpp: 'cpp',
    c: 'c',
    h: 'c',
    swift: 'swift',
    sql: 'sql',
    sh: 'bash',
    yml: 'yaml',
    yaml: 'yaml',
    json: 'json',
    css: 'css',
    scss: 'scss',
    html: 'html',
    vue: 'vue',
    md: 'markdown',
};

export const languageFor = (path: string) => LANGUAGE_BY_EXT[path.split('.').pop()?.toLowerCase() ?? ''] ?? '';

/** Removes our hidden markers from model text so it cannot impersonate them. */
export const sanitize = (text: string) => text.replace(/<!--\s*reviewpilot:[^>]*-->/gi, '').trim();

/** Strips stray markdown fences the model may still wrap around code. */
export const stripFences = (code: string) =>
    code
        .replace(/^\s*```[\w-]*\s*\n?/, '')
        .replace(/\n?\s*```\s*$/, '')
        .replace(/\s+$/, '');

/** A fence longer than any backtick run inside the code. */
function fence(code: string): string {
    const longest = Math.max(2, ...(code.match(/`+/g) ?? []).map((m) => m.length));
    return '`'.repeat(longest + 1);
}

export const truncate = (text: string, max: number) =>
    text.length > max ? `${text.slice(0, max - 20)}\n\n…(truncated)` : text;

export const fingerprintMarker = (fp: string) => `<!-- reviewpilot:fp:${fp} -->`;

export function inlineCommentBody(issue: PlacedIssue, fp: string): string {
    const parts = [
        `${SEVERITY_ICON[issue.severity]} **${SEVERITY_LABEL[issue.severity]}** · ${issue.category} — ${sanitize(issue.title)}`,
        sanitize(issue.explanation),
    ];
    if (issue.suggestedFix?.trim()) {
        const code = stripFences(issue.suggestedFix);
        const f = fence(code);
        parts.push(`**Suggested fix:**\n${f}${languageFor(issue.path)}\n${code}\n${f}`);
    }
    parts.push(fingerprintMarker(fp));
    return truncate(parts.join('\n\n'), MAX_BODY);
}

export interface SeverityCounts {
    critical: number;
    warning: number;
    suggestion: number;
}

export function countBySeverity(issues: Pick<ReviewIssue, 'severity'>[]): SeverityCounts {
    const counts: SeverityCounts = { critical: 0, warning: 0, suggestion: 0 };
    for (const i of issues) counts[i.severity]++;
    return counts;
}

export interface SummaryInput {
    headSha: string;
    summary: string;
    walkthrough: { path: string; change: string }[];
    /** Issues posted inline. */
    inline: PlacedIssue[];
    /** Issues that could not be placed on a diff line, or exceeded the inline limit. */
    other: (UnplacedIssue | PlacedIssue)[];
    skipped: SkippedFile[];
    contextNote?: string;
    /** Problem with the repository's .reviewpilot.yml (the defaults were used). */
    configNote?: string;
    filesReviewed: number;
    /** What this run covered. Absent = a plain full review. */
    scope?: ReviewScope;
    /** Totals across all runs of the PR. Absent = this run only. */
    progress?: ReviewProgress;
}

export interface ReviewScope {
    kind: 'full' | 'incremental';
    /** Last reviewed commit (incremental runs). */
    baseSha?: string;
    /** Why a later run reviewed everything again. */
    fullReason?: string;
}

export interface ReviewProgress {
    /** Open inline issues across all pushes, by severity. */
    open: SeverityCounts;
    resolvedTotal: number;
    resolvedThisRun: number;
    /** Inline comments first posted in this run. */
    newThisRun: number;
}

export const addCounts = (a: SeverityCounts, b: SeverityCounts): SeverityCounts => ({
    critical: a.critical + b.critical,
    warning: a.warning + b.warning,
    suggestion: a.suggestion + b.suggestion,
});

const total = (c: SeverityCounts) => c.critical + c.warning + c.suggestion;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function summaryBody(input: SummaryInput): string {
    const lines: string[] = [SUMMARY_MARKER, '## 🤖 ReviewPilot review', ''];
    const otherCounts = countBySeverity(input.other);

    if (input.scope?.kind === 'incremental' && input.scope.baseSha) {
        lines.push(
            `### Changes since last review (\`${input.scope.baseSha.slice(0, 7)}\` → \`${input.headSha.slice(0, 7)}\`)`,
            '',
        );
    } else if (input.scope?.fullReason) {
        lines.push(`> Full review: ${input.scope.fullReason}.`, '');
    }
    lines.push(sanitize(input.summary) || '_No summary was produced._', '');

    if (input.progress) {
        const p = input.progress;
        if (input.scope?.kind === 'incremental') {
            lines.push(
                `This push: **${plural(p.newThisRun, 'new issue')}**, **${p.resolvedThisRun} resolved** in ${plural(input.filesReviewed, 'reviewed file')}.`,
                '',
            );
        }
        const open = addCounts(p.open, otherCounts);
        if (total(open) === 0) {
            lines.push(
                p.resolvedTotal
                    ? `**No open issues.** ${plural(p.resolvedTotal, 'issue')} resolved so far. 🎉`
                    : `**No issues found** in ${plural(input.filesReviewed, 'reviewed file')}.`,
                '',
            );
        } else {
            lines.push(
                '**Open issues on this pull request**',
                '',
                '| 🔴 Critical | 🟡 Warning | 🔵 Suggestion | ✅ Resolved |',
                '|:-:|:-:|:-:|:-:|',
                `| ${open.critical} | ${open.warning} | ${open.suggestion} | ${p.resolvedTotal} |`,
                '',
            );
        }
    } else {
        const counts = countBySeverity([...input.inline, ...input.other]);
        lines.push(
            total(counts) === 0
                ? `**No issues found** in ${plural(input.filesReviewed, 'reviewed file')}.`
                : `| 🔴 Critical | 🟡 Warning | 🔵 Suggestion | Inline comments |\n|:-:|:-:|:-:|:-:|\n| ${counts.critical} | ${counts.warning} | ${counts.suggestion} | ${input.inline.length} |`,
            '',
        );
    }

    if (input.walkthrough.length) {
        lines.push('<details>', `<summary>Walkthrough (${input.walkthrough.length} files)</summary>`, '');
        lines.push('| File | Change |', '|---|---|');
        for (const w of input.walkthrough) {
            lines.push(
                `| \`${w.path.replace(/\|/g, '\\|')}\` | ${sanitize(w.change).replace(/\n/g, ' ').replace(/\|/g, '\\|')} |`,
            );
        }
        lines.push('', '</details>', '');
    }

    if (input.other.length) {
        lines.push('### Other observations', '');
        for (const i of [...input.other].sort((a, b) => rank(a) - rank(b))) {
            lines.push(
                `- ${SEVERITY_ICON[i.severity]} **${sanitize(i.title)}** (\`${i.path}${i.line ? `:${i.line}` : ''}\`): ${sanitize(i.explanation).replace(/\n+/g, ' ')}`,
            );
        }
        lines.push('');
    }

    if (input.skipped.length) {
        lines.push('<details>', `<summary>Files not reviewed (${input.skipped.length})</summary>`, '');
        for (const s of input.skipped) lines.push(`- \`${s.path}\`: ${s.reason}`);
        lines.push('', '</details>', '');
    }

    if (input.configNote) lines.push(`> ⚠️ ${input.configNote}`, '');
    if (input.contextNote) lines.push(`> ${input.contextNote}`, '');
    lines.push(`<sub>Reviewed commit \`${input.headSha.slice(0, 7)}\`</sub>`);
    return truncate(lines.join('\n'), MAX_BODY);
}

const rank = (i: Pick<ReviewIssue, 'severity'>) => ({ critical: 0, warning: 1, suggestion: 2 })[i.severity];

// ---------------------------------------------------------------------------
// Check run
// ---------------------------------------------------------------------------

export type CheckConclusion = 'success' | 'neutral' | 'failure' | 'skipped';

/** critical → failure, warnings → neutral, otherwise success. */
export function conclusionFor(counts: SeverityCounts): CheckConclusion {
    if (counts.critical > 0) return 'failure';
    if (counts.warning > 0) return 'neutral';
    return 'success';
}

export function checkOutput(counts: SeverityCounts, summary: string) {
    const total = counts.critical + counts.warning + counts.suggestion;
    const title =
        total === 0
            ? 'No issues found'
            : `${counts.critical} critical, ${counts.warning} warning${counts.warning === 1 ? '' : 's'}, ${counts.suggestion} suggestion${counts.suggestion === 1 ? '' : 's'}`;
    return { title, summary: truncate(sanitize(summary) || title, MAX_BODY) };
}

export function failedCheckOutput(reason: string) {
    return {
        title: 'ReviewPilot could not complete the review',
        summary: truncate(
            `The review failed: ${reason}\n\nPush a new commit or re-run the check to try again.`,
            MAX_BODY,
        ),
    };
}

export interface Annotation {
    path: string;
    start_line: number;
    end_line: number;
    annotation_level: 'failure' | 'warning' | 'notice';
    title: string;
    message: string;
}

const ANNOTATION_LEVEL = { critical: 'failure', warning: 'warning', suggestion: 'notice' } as const;

/** Annotations only from validated lines. */
export function annotationsFor(issues: PlacedIssue[]): Annotation[] {
    return issues.map((i) => ({
        path: i.path,
        start_line: i.line,
        end_line: i.line,
        annotation_level: ANNOTATION_LEVEL[i.severity],
        title: truncate(sanitize(i.title), 255),
        message: truncate(sanitize(i.explanation) || sanitize(i.title), 60_000),
    }));
}

export function chunk<T>(items: T[], size: number): T[][] {
    const out: T[][] = [];
    for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
    return out;
}
