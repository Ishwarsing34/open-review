/**
 * Unified-diff parser (the `application/vnd.github.v3.diff` format).
 * Produces one structure that is the single source of truth for line numbers: it feeds both the
 * numbered prompt and the validation of every comment we post.
 */

export type DiffLineType = 'add' | 'del' | 'context';

export interface DiffLine {
    type: DiffLineType;
    content: string;
    /** Line number in the old file (null for added lines). */
    oldLine: number | null;
    /** Line number in the new file (null for removed lines). */
    newLine: number | null;
}

export interface DiffHunk {
    header: string;
    oldStart: number;
    oldLines: number;
    newStart: number;
    newLines: number;
    lines: DiffLine[];
}

export type DiffFileStatus = 'added' | 'deleted' | 'modified' | 'renamed';

export interface DiffFile {
    /** Path in the new version (the old path for deleted files). */
    path: string;
    oldPath: string;
    status: DiffFileStatus;
    binary: boolean;
    hunks: DiffHunk[];
    additions: number;
    deletions: number;
}

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

/** Undoes git's C-style quoting of unusual paths: "a/caf\303\251.ts" -> a/café.ts */
export function unquotePath(raw: string): string {
    const trimmed = raw.trim();
    if (!trimmed.startsWith('"') || !trimmed.endsWith('"')) return trimmed;
    const body = trimmed.slice(1, -1);
    const bytes: number[] = [];
    for (let i = 0; i < body.length; i++) {
        const ch = body[i] as string;
        if (ch !== '\\') {
            bytes.push(...Buffer.from(ch, 'utf8'));
            continue;
        }
        const next = body[i + 1] ?? '';
        if (/[0-7]/.test(next)) {
            bytes.push(parseInt(body.slice(i + 1, i + 4), 8));
            i += 3;
            continue;
        }
        const escapes: Record<string, string> = { n: '\n', t: '\t', '"': '"', '\\': '\\', r: '\r' };
        bytes.push(...Buffer.from(escapes[next] ?? next, 'utf8'));
        i += 1;
    }
    return Buffer.from(bytes).toString('utf8');
}

function stripPrefix(path: string): string {
    const p = unquotePath(path);
    if (p === '/dev/null') return p;
    return p.replace(/^[ab]\//, '');
}

/** Paths from "diff --git a/x b/y". Ambiguous when paths contain " b/", so ---/+++ lines win when present. */
function pathsFromGitHeader(line: string): { oldPath: string; newPath: string } {
    const rest = line.slice('diff --git '.length);
    if (rest.startsWith('"')) {
        const end = rest.indexOf('"', 1);
        return { oldPath: stripPrefix(rest.slice(0, end + 1)), newPath: stripPrefix(rest.slice(end + 2)) };
    }
    // Same path on both sides is the common case: "a/<p> b/<p>".
    const half = (rest.length - 1) / 2;
    if (Number.isInteger(half) && rest.slice(2, half) === rest.slice(half + 3)) {
        const p = rest.slice(2, half);
        return { oldPath: p, newPath: p };
    }
    const idx = rest.indexOf(' b/');
    return { oldPath: stripPrefix(rest.slice(0, idx)), newPath: stripPrefix(rest.slice(idx + 1)) };
}

export function parseDiff(diff: string): DiffFile[] {
    const files: DiffFile[] = [];
    const lines = diff.replace(/\r\n/g, '\n').split('\n');

    let file: DiffFile | null = null;
    let hunk: DiffHunk | null = null;
    let oldNo = 0;
    let newNo = 0;
    // Lines left in the current hunk, so a "--- " or "+++ " line inside a hunk is read as content.
    let oldLeft = 0;
    let newLeft = 0;

    const finish = () => {
        if (file) {
            if (file.status === 'deleted') file.path = file.oldPath;
            files.push(file);
        }
        file = null;
        hunk = null;
    };

    for (const line of lines) {
        if (line.startsWith('diff --git ')) {
            finish();
            const { oldPath, newPath } = pathsFromGitHeader(line);
            file = { path: newPath, oldPath, status: 'modified', binary: false, hunks: [], additions: 0, deletions: 0 };
            continue;
        }
        if (!file) continue;
        const current: DiffFile = file;

        if (hunk && (oldLeft > 0 || newLeft > 0)) {
            const h: DiffHunk = hunk;
            const marker = line[0];
            if (marker === '+') {
                h.lines.push({ type: 'add', content: line.slice(1), oldLine: null, newLine: newNo++ });
                current.additions++;
                newLeft--;
                continue;
            }
            if (marker === '-') {
                h.lines.push({ type: 'del', content: line.slice(1), oldLine: oldNo++, newLine: null });
                current.deletions++;
                oldLeft--;
                continue;
            }
            if (marker === ' ' || line === '') {
                h.lines.push({ type: 'context', content: line.slice(1), oldLine: oldNo++, newLine: newNo++ });
                oldLeft--;
                newLeft--;
                continue;
            }
            if (marker === '\\') continue; // "\ No newline at end of file"
        }

        const hunkMatch = HUNK_RE.exec(line);
        if (hunkMatch) {
            const oldStart = Number(hunkMatch[1]);
            const oldLines = hunkMatch[2] === undefined ? 1 : Number(hunkMatch[2]);
            const newStart = Number(hunkMatch[3]);
            const newLines = hunkMatch[4] === undefined ? 1 : Number(hunkMatch[4]);
            hunk = { header: line, oldStart, oldLines, newStart, newLines, lines: [] };
            current.hunks.push(hunk);
            oldNo = oldStart;
            newNo = newStart;
            oldLeft = oldLines;
            newLeft = newLines;
            continue;
        }

        if (line.startsWith('\\')) continue;
        if (line.startsWith('new file mode')) current.status = 'added';
        else if (line.startsWith('deleted file mode')) current.status = 'deleted';
        else if (line.startsWith('rename from ')) {
            current.oldPath = unquotePath(line.slice('rename from '.length));
            current.status = 'renamed';
        } else if (line.startsWith('rename to ')) {
            current.path = unquotePath(line.slice('rename to '.length));
            current.status = 'renamed';
        } else if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) current.binary = true;
        else if (line.startsWith('--- ')) {
            const p = stripPrefix(line.slice(4));
            if (p === '/dev/null') current.status = 'added';
            else current.oldPath = p;
        } else if (line.startsWith('+++ ')) {
            const p = stripPrefix(line.slice(4));
            if (p === '/dev/null') current.status = 'deleted';
            else current.path = p;
        }
    }
    finish();
    return files;
}

/** New-file line numbers that GitHub accepts for a RIGHT-side review comment (added and context lines). */
export function commentableLines(file: DiffFile): Set<number> {
    const set = new Set<number>();
    for (const h of file.hunks) {
        for (const l of h.lines) if (l.newLine !== null) set.add(l.newLine);
    }
    return set;
}

export const changedLineCount = (file: DiffFile) => file.additions + file.deletions;
