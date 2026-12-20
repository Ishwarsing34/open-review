import { logger } from '@repo/logger';
import type { Octokit } from 'octokit';
import {
    type Annotation,
    CHECK_NAME,
    type CheckConclusion,
    chunk,
    MAX_ANNOTATIONS_PER_REQUEST,
    SUMMARY_MARKER,
} from './format.js';

export interface RepoRef {
    owner: string;
    repo: string;
}

const statusOf = (e: unknown) => (e as { status?: number })?.status;

// ---------------------------------------------------------------------------
// Pull request and diff
// ---------------------------------------------------------------------------

export async function fetchPullRequest(octokit: Octokit, ref: RepoRef, prNumber: number) {
    const { data } = await octokit.rest.pulls.get({ ...ref, pull_number: prNumber });
    return data;
}

/**
 * The PR's unified diff. GitHub refuses the .diff media type for very large PRs (406/422); then the
 * diff is rebuilt from the paginated file list's per-file patches.
 */
export async function fetchDiff(octokit: Octokit, ref: RepoRef, prNumber: number): Promise<string> {
    try {
        const { data } = await octokit.rest.pulls.get({ ...ref, pull_number: prNumber, mediaType: { format: 'diff' } });
        return data as unknown as string;
    } catch (error) {
        if (statusOf(error) !== 406 && statusOf(error) !== 422) throw error;
        logger.info({ ...ref, prNumber }, 'Diff too large for the diff media type; rebuilding from file patches');
    }
    const files = await octokit.paginate(octokit.rest.pulls.listFiles, {
        ...ref,
        pull_number: prNumber,
        per_page: 100,
    });
    return files
        .map((f) => {
            const oldPath = f.previous_filename ?? f.filename;
            const header = [`diff --git a/${oldPath} b/${f.filename}`];
            if (f.status === 'renamed') header.push(`rename from ${oldPath}`, `rename to ${f.filename}`);
            if (!f.patch) {
                header.push(`Binary files a/${oldPath} and b/${f.filename} differ`);
                return header.join('\n');
            }
            header.push(
                f.status === 'added' ? '--- /dev/null' : `--- a/${oldPath}`,
                f.status === 'removed' ? '+++ /dev/null' : `+++ b/${f.filename}`,
                f.patch,
            );
            return header.join('\n');
        })
        .join('\n');
}

// ---------------------------------------------------------------------------
// Check run
// ---------------------------------------------------------------------------

export async function createCheckRun(octokit: Octokit, ref: RepoRef, headSha: string, detailsUrl?: string) {
    const { data } = await octokit.rest.checks.create({
        ...ref,
        name: CHECK_NAME,
        head_sha: headSha,
        status: 'in_progress',
        started_at: new Date().toISOString(),
        ...(detailsUrl ? { details_url: detailsUrl } : {}),
        output: { title: 'Review in progress', summary: 'ReviewPilot is analyzing the changes.' },
    });
    return data.id;
}

/**
 * Finishes the check run. Annotations go out in batches of 50 (GitHub's per-request limit): every batch but
 * the last as an in-progress update, the last together with the conclusion.
 */
export async function completeCheckRun(
    octokit: Octokit,
    ref: RepoRef,
    checkRunId: number,
    conclusion: CheckConclusion,
    output: { title: string; summary: string },
    annotations: Annotation[] = [],
) {
    const batches = chunk(annotations, MAX_ANNOTATIONS_PER_REQUEST);
    for (const batch of batches.slice(0, -1)) {
        await octokit.rest.checks.update({
            ...ref,
            check_run_id: checkRunId,
            output: { ...output, annotations: batch },
        });
    }
    const last = batches.at(-1);
    await octokit.rest.checks.update({
        ...ref,
        check_run_id: checkRunId,
        status: 'completed',
        conclusion,
        completed_at: new Date().toISOString(),
        output: { ...output, ...(last ? { annotations: last } : {}) },
    });
}

// ---------------------------------------------------------------------------
// Inline review comments
// ---------------------------------------------------------------------------

export interface InlineComment {
    path: string;
    line: number;
    body: string;
    fingerprint: string;
}

export interface PostedComment {
    fingerprint: string;
    githubCommentId: number;
    threadNodeId?: string;
}

const FP_RE = /<!-- reviewpilot:fp:([a-f0-9]{64}) -->/;

/** Fingerprints of every inline comment the bot already has on the PR (all pages). */
export async function existingFingerprints(
    octokit: Octokit,
    ref: RepoRef,
    prNumber: number,
): Promise<Map<string, PostedComment>> {
    const comments = await octokit.paginate(octokit.rest.pulls.listReviewComments, {
        ...ref,
        pull_number: prNumber,
        per_page: 100,
    });
    const map = new Map<string, PostedComment>();
    for (const c of comments) {
        const fp = FP_RE.exec(c.body ?? '')?.[1];
        if (fp && c.user?.type === 'Bot') map.set(fp, { fingerprint: fp, githubCommentId: c.id });
    }
    return map;
}

/**
 * Posts all inline comments as ONE pull-request review (one notification, all-or-nothing).
 * If GitHub still rejects the batch (422), falls back to posting one by one and reports which failed.
 */
export async function postReview(
    octokit: Octokit,
    ref: RepoRef,
    prNumber: number,
    headSha: string,
    body: string,
    comments: InlineComment[],
): Promise<{ posted: PostedComment[]; failed: InlineComment[] }> {
    if (comments.length === 0) return { posted: [], failed: [] };
    try {
        const { data: review } = await octokit.rest.pulls.createReview({
            ...ref,
            pull_number: prNumber,
            commit_id: headSha,
            event: 'COMMENT',
            body,
            comments: comments.map((c) => ({ path: c.path, line: c.line, side: 'RIGHT' as const, body: c.body })),
        });
        const created = await octokit.paginate(octokit.rest.pulls.listCommentsForReview, {
            ...ref,
            pull_number: prNumber,
            review_id: review.id,
            per_page: 100,
        });
        const posted: PostedComment[] = [];
        for (const c of created) {
            const fp = FP_RE.exec(c.body ?? '')?.[1];
            if (fp) posted.push({ fingerprint: fp, githubCommentId: c.id });
        }
        return { posted, failed: [] };
    } catch (error) {
        if (statusOf(error) !== 422) throw error;
        logger.warn(
            { ...ref, prNumber, count: comments.length },
            'Batch review rejected (422); posting comments individually',
        );
    }

    const posted: PostedComment[] = [];
    const failed: InlineComment[] = [];
    for (const c of comments) {
        try {
            const { data } = await octokit.rest.pulls.createReviewComment({
                ...ref,
                pull_number: prNumber,
                commit_id: headSha,
                path: c.path,
                line: c.line,
                side: 'RIGHT',
                body: c.body,
            });
            posted.push({ fingerprint: c.fingerprint, githubCommentId: data.id });
        } catch (error) {
            if (statusOf(error) !== 422) throw error;
            failed.push(c);
        }
    }
    return { posted, failed };
}

// ---------------------------------------------------------------------------
// Sticky summary
// ---------------------------------------------------------------------------

/** Creates or updates the single summary comment marked with SUMMARY_MARKER. Returns its id. */
export async function upsertSummaryComment(
    octokit: Octokit,
    ref: RepoRef,
    prNumber: number,
    body: string,
    knownCommentId?: number,
): Promise<number> {
    if (knownCommentId) {
        try {
            await octokit.rest.issues.updateComment({ ...ref, comment_id: knownCommentId, body });
            return knownCommentId;
        } catch (error) {
            if (statusOf(error) !== 404) throw error;
        }
    }
    const comments = await octokit.paginate(octokit.rest.issues.listComments, {
        ...ref,
        issue_number: prNumber,
        per_page: 100,
    });
    const existing = comments.find((c) => c.user?.type === 'Bot' && c.body?.includes(SUMMARY_MARKER));
    if (existing) {
        await octokit.rest.issues.updateComment({ ...ref, comment_id: existing.id, body });
        return existing.id;
    }
    const { data } = await octokit.rest.issues.createComment({ ...ref, issue_number: prNumber, body });
    return data.id;
}

// ---------------------------------------------------------------------------
// Incremental reviews
// ---------------------------------------------------------------------------

export interface CompareResult {
    status: 'ahead' | 'behind' | 'diverged' | 'identical';
    filesChanged: number;
    /** Unified diff of base...head; empty unless status is ahead/identical and the diff was small enough. */
    diff: string;
}

/**
 * Compares the last reviewed commit with the new head. Returns 'missing' when GitHub no longer has the old
 * commit (force-push + GC). The diff is fetched only when an incremental review is possible.
 */
export async function fetchCompare(
    octokit: Octokit,
    ref: RepoRef,
    baseSha: string,
    headSha: string,
    maxFiles: number,
): Promise<CompareResult | 'missing'> {
    const basehead = `${baseSha}...${headSha}`;
    let data: { status: string; files?: unknown[] };
    try {
        ({ data } = await octokit.rest.repos.compareCommitsWithBasehead({ ...ref, basehead }));
    } catch (error) {
        if (statusOf(error) === 404 || statusOf(error) === 422) return 'missing';
        throw error;
    }
    const status = data.status as CompareResult['status'];
    // The JSON lists at most 300 files; a full page means "possibly more".
    const filesChanged = data.files?.length ?? 0;
    if ((status !== 'ahead' && status !== 'identical') || filesChanged > maxFiles) {
        return { status, filesChanged, diff: '' };
    }
    if (status === 'identical') return { status, filesChanged: 0, diff: '' };
    try {
        const res = await octokit.rest.repos.compareCommitsWithBasehead({
            ...ref,
            basehead,
            mediaType: { format: 'diff' },
        });
        return { status, filesChanged, diff: res.data as unknown as string };
    } catch (error) {
        if (statusOf(error) === 406 || statusOf(error) === 422) {
            return { status, filesChanged: Number.POSITIVE_INFINITY, diff: '' };
        }
        throw error;
    }
}

/** Raw file content at a commit, or null if the file does not exist there. */
export async function fetchFileAtRef(
    octokit: Octokit,
    ref: RepoRef,
    path: string,
    sha: string,
): Promise<string | null> {
    try {
        const res = await octokit.rest.repos.getContent({ ...ref, path, ref: sha, mediaType: { format: 'raw' } });
        return typeof res.data === 'string' ? res.data : null;
    } catch (error) {
        if (statusOf(error) === 404) return null;
        throw error;
    }
}

// ---------------------------------------------------------------------------
// Review threads (GraphQL)
// ---------------------------------------------------------------------------

export interface ThreadInfo {
    id: string;
    isResolved: boolean;
}

const THREADS_QUERY = `query($owner: String!, $repo: String!, $pr: Int!, $cursor: String) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $pr) {
      reviewThreads(first: 100, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes { id isResolved comments(first: 1) { nodes { databaseId } } }
      }
    }
  }
}`;

interface ThreadsResponse {
    repository: {
        pullRequest: {
            reviewThreads: {
                pageInfo: { hasNextPage: boolean; endCursor: string | null };
                nodes: { id: string; isResolved: boolean; comments: { nodes: { databaseId: number | null }[] } }[];
            };
        } | null;
    } | null;
}

/** Map from the REST id of a thread's first comment to the thread's GraphQL id and state (all pages). */
export async function fetchReviewThreads(
    octokit: Octokit,
    ref: RepoRef,
    prNumber: number,
): Promise<Map<number, ThreadInfo>> {
    const map = new Map<number, ThreadInfo>();
    let cursor: string | null = null;
    for (let page = 0; page < 50; page++) {
        const res: ThreadsResponse = await octokit.graphql<ThreadsResponse>(THREADS_QUERY, {
            owner: ref.owner,
            repo: ref.repo,
            pr: prNumber,
            cursor,
        });
        const threads = res.repository?.pullRequest?.reviewThreads;
        if (!threads) break;
        for (const t of threads.nodes) {
            const first = t.comments.nodes[0]?.databaseId;
            if (first) map.set(first, { id: t.id, isResolved: t.isResolved });
        }
        if (!threads.pageInfo.hasNextPage) break;
        cursor = threads.pageInfo.endCursor;
    }
    return map;
}

export async function setThreadResolved(octokit: Octokit, threadId: string, resolved: boolean): Promise<void> {
    const mutation = resolved
        ? 'mutation($id: ID!) { resolveReviewThread(input: { threadId: $id }) { thread { id } } }'
        : 'mutation($id: ID!) { unresolveReviewThread(input: { threadId: $id }) { thread { id } } }';
    await octokit.graphql(mutation, { id: threadId });
}
