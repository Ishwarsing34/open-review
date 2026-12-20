/** What GitHub's compare API told us about lastReviewedSha...headSha. */
export interface CompareInfo {
    /** ahead = head descends from base (normal push); diverged/behind = history rewritten. */
    status: 'ahead' | 'behind' | 'diverged' | 'identical';
    /** Number of changed files (Infinity when the diff was too large to fetch). */
    filesChanged: number;
}

export type ScopeDecision = { kind: 'full'; reason: string } | { kind: 'incremental'; baseSha: string };

export const MAX_INCREMENTAL_FILES = 300;

/**
 * Review only the changes since the last completed run when that is safe; otherwise review the whole PR.
 * `compare` is 'missing' when GitHub no longer knows the old commit (force-push followed by garbage collection).
 */
export function decideScope(
    previousHeadSha: string | undefined,
    compare: CompareInfo | 'missing' | undefined,
    maxFiles = MAX_INCREMENTAL_FILES,
): ScopeDecision {
    if (!previousHeadSha) return { kind: 'full', reason: 'first review of this pull request' };
    if (!compare || compare === 'missing') {
        return { kind: 'full', reason: 'the previously reviewed commit no longer exists (force-push)' };
    }
    if (compare.status === 'diverged' || compare.status === 'behind') {
        return {
            kind: 'full',
            reason: 'the branch history was rewritten since the last review (force-push or rebase)',
        };
    }
    if (compare.filesChanged > maxFiles) {
        return { kind: 'full', reason: `more than ${maxFiles} files changed since the last review` };
    }
    return { kind: 'incremental', baseSha: previousHeadSha };
}
