import type { DiffFile, DiffHunk } from './parse.js';

/**
 * Renders a diff with explicit line numbers so the model can cite real ones:
 *   R   42 | + added line        (new-file line 42)
 *   R   43 |   context line      (new-file line 43)
 *   L   17 | - removed line      (old-file line 17)
 */
export function renderHunk(hunk: DiffHunk): string {
    const out = [hunk.header];
    for (const l of hunk.lines) {
        if (l.type === 'del') out.push(`L ${String(l.oldLine).padStart(4)} | - ${l.content}`);
        else out.push(`R ${String(l.newLine).padStart(4)} | ${l.type === 'add' ? '+' : ' '} ${l.content}`);
    }
    return out.join('\n');
}

export function renderFileHeader(file: DiffFile): string {
    const rename = file.status === 'renamed' ? `, renamed from ${file.oldPath}` : '';
    return `### File: ${file.path} (${file.status}${rename}, +${file.additions} -${file.deletions})`;
}

export function renderFile(file: DiffFile): string {
    return [renderFileHeader(file), ...file.hunks.map(renderHunk)].join('\n');
}

export function renderNumberedDiff(files: DiffFile[]): string {
    return files.map(renderFile).join('\n\n');
}
