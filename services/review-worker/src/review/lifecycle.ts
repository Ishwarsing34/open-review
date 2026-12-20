import { normalizeCode } from './validate.js';

export interface TrackedComment {
    id: string;
    fingerprint: string;
    path: string;
    code: string;
}

export interface LifecycleInput {
    /** Fingerprints the model reported (and we placed) in this run. */
    seen: Set<string>;
    /** Paths in the PR's full diff at the new head. */
    prPaths: Set<string>;
    /** Paths whose content changed in the reviewed range (incremental: this push; full: the whole PR). */
    touchedPaths: Set<string>;
    /** Head-commit content of touched files that have open comments (null = file no longer exists). */
    headContent: Map<string, string | null>;
}

export interface LifecycleResult {
    /** The flagged code is gone: resolve the thread. */
    resolve: TrackedComment[];
    /** The file left the PR (reverted or deleted): GitHub shows the thread as outdated. */
    outdated: TrackedComment[];
    /** Can't tell (untouched file, or the code is still there): leave open. */
    keep: TrackedComment[];
}

/** Paths whose head content is needed to classify these open comments. */
export function pathsNeedingContent(open: TrackedComment[], input: Omit<LifecycleInput, 'headContent'>): string[] {
    const paths = new Set<string>();
    for (const c of open) {
        if (
            !input.seen.has(c.fingerprint) &&
            input.prPaths.has(c.path) &&
            input.touchedPaths.has(c.path) &&
            c.code.trim()
        ) {
            paths.add(c.path);
        }
    }
    return [...paths];
}

/**
 * Decides what happens to each open comment after a run. A comment is only resolved when we can prove the
 * flagged code changed: its file was touched in the reviewed range and the code line no longer exists at head.
 * Not being re-reported is never enough (an incremental review does not see untouched code).
 */
export function classifyOpenComments(open: TrackedComment[], input: LifecycleInput): LifecycleResult {
    const result: LifecycleResult = { resolve: [], outdated: [], keep: [] };
    const linesByPath = new Map<string, Set<string>>();

    for (const c of open) {
        if (input.seen.has(c.fingerprint)) {
            result.keep.push(c);
            continue;
        }
        if (!input.prPaths.has(c.path)) {
            result.outdated.push(c);
            continue;
        }
        if (!input.touchedPaths.has(c.path) || !c.code.trim()) {
            result.keep.push(c);
            continue;
        }
        const content = input.headContent.get(c.path);
        if (content === undefined) {
            result.keep.push(c); // couldn't fetch: don't guess
            continue;
        }
        if (content === null) {
            result.outdated.push(c);
            continue;
        }
        let lines = linesByPath.get(c.path);
        if (!lines) {
            lines = new Set(content.split(/\r?\n/).map(normalizeCode).filter(Boolean));
            linesByPath.set(c.path, lines);
        }
        if (lines.has(normalizeCode(c.code))) result.keep.push(c);
        else result.resolve.push(c);
    }
    return result;
}
