export interface Chunk {
    index: number;
    content: string;
    /** 1-based, inclusive, real line numbers in the file (blank lines count). */
    startLine: number;
    endLine: number;
}

export interface ChunkOptions {
    maxLines: number;
    overlapLines: number;
    /** gemini-embedding-001 reads ~2k tokens; keep chunks well under that. */
    maxChars: number;
}

export const DEFAULT_CHUNK_OPTIONS: ChunkOptions = { maxLines: 120, overlapLines: 20, maxChars: 6000 };

export const isBinary = (content: string) => content.includes('\u0000');

/**
 * Splits a file into overlapping line windows. Blank lines are kept so line numbers stay true, a window ends
 * early when it would exceed maxChars, and a single over-long line (minified code) is truncated.
 */
export function chunkFile(content: string, options: ChunkOptions = DEFAULT_CHUNK_OPTIONS): Chunk[] {
    if (!content.trim() || isBinary(content)) return [];
    const lines = content.replace(/\r\n/g, '\n').split('\n');
    if (lines.at(-1) === '') lines.pop(); // trailing newline is not a line

    const chunks: Chunk[] = [];
    let start = 0;
    while (start < lines.length) {
        let end = start;
        let chars = 0;
        while (end < lines.length && end - start < options.maxLines) {
            const len = Math.min((lines[end] as string).length, options.maxChars) + 1;
            if (end > start && chars + len > options.maxChars) break;
            chars += len;
            end++;
        }
        const window = lines
            .slice(start, end)
            .map((l) => (l.length > options.maxChars ? l.slice(0, options.maxChars) : l));
        if (window.some((l) => l.trim())) {
            chunks.push({ index: chunks.length, content: window.join('\n'), startLine: start + 1, endLine: end });
        }
        if (end >= lines.length) break;
        start = Math.max(end - options.overlapLines, start + 1);
    }
    return chunks;
}
