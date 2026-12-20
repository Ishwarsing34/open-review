import { Pinecone } from '@pinecone-database/pinecone';
import { embedTexts } from '@repo/ai';
import prisma from '@repo/db';
import { logger } from '@repo/logger';
import { createRateLimiter, redis } from '@repo/redis';
import type { DiffFile } from '../diff/parse.js';

export interface ContextResult {
    snippets: string[];
    /** Why context was not used, for the summary. Undefined when it was used. */
    skippedReason?: string;
}

const TIMEOUT_MS = Number(process.env.CONTEXT_TIMEOUT_MS ?? 10_000);
const MAX_FILES = 5;
const TOP_K = 3;
const CHAR_BUDGET = 32_000; // ~8k tokens

/** Same bucket as the indexer: one Gemini embedding quota for the whole system. */
const embedLimiter = createRateLimiter(redis, 'gemini-embed', Number(process.env.EMBED_RPM ?? 60));

let index: ReturnType<Pinecone['index']> | undefined;
function getIndex() {
    if (!process.env.PINECONE_SECRET_KEY) return undefined;
    index ??= new Pinecone({ apiKey: process.env.PINECONE_SECRET_KEY }).index(
        process.env.PINECONE_INDEX || 'code-review',
    );
    return index;
}

/** Query text built from the changed code of one file (not the PR title). */
export function queryForFile(file: DiffFile, maxChars = 1500): string {
    const added = file.hunks.flatMap((h) => h.lines.filter((l) => l.type === 'add').map((l) => l.content));
    return `${file.path}\n${added.join('\n')}`.slice(0, maxChars);
}

interface Match {
    path: string;
    chunkId: string;
    score: number;
}

/** Best matches across queries, deduplicated, excluding files the PR itself changes. */
export function selectMatches(
    results: { id: string; score?: number; metadata?: Record<string, unknown> }[][],
    changedPaths: Set<string>,
): Match[] {
    const best = new Map<string, Match>();
    for (const m of results.flat()) {
        const path = String(m.metadata?.path ?? '');
        const chunkId = m.metadata?.chunkId;
        if (typeof chunkId !== 'string' || !path || changedPaths.has(path)) continue;
        const prev = best.get(chunkId);
        if (!prev || (m.score ?? 0) > prev.score) best.set(chunkId, { path, chunkId, score: m.score ?? 0 });
    }
    return [...best.values()].sort((a, b) => b.score - a.score);
}

async function retrieve(repositoryId: string, files: DiffFile[]): Promise<ContextResult> {
    const idx = getIndex();
    if (!idx) return { snippets: [], skippedReason: 'Codebase context is not configured.' };

    // Only the default branch is indexed; it is the codebase the PR is merged into.
    const branch = await prisma.repositoryBranch.findFirst({ where: { repositoryId, isDefault: true } });
    if (branch?.indexingStatus !== 'indexed') {
        return { snippets: [], skippedReason: 'Codebase context was skipped: the repository is not indexed yet.' };
    }

    const targets = [...files].sort((a, b) => b.additions - a.additions).slice(0, MAX_FILES);
    // Reviews never wait for embedding quota: if the shared bucket is empty, review without context.
    if ((await embedLimiter.tryAcquire()) > 0) {
        return { snippets: [], skippedReason: 'Codebase context was skipped: the embedding rate limit was reached.' };
    }
    const vectors = await embedTexts(
        targets.map((f) => queryForFile(f)),
        'RETRIEVAL_QUERY',
    );
    const ns = idx.namespace(repositoryId);
    const results = await Promise.all(
        vectors.map(async (vector) => {
            const res = await ns.query({ vector, topK: TOP_K, filter: { branchId: branch.id }, includeMetadata: true });
            return res.matches.map((m) => ({
                id: m.id,
                score: m.score,
                metadata: m.metadata as Record<string, unknown>,
            }));
        }),
    );

    const matches = selectMatches(results, new Set(files.map((f) => f.path)));
    const rows = await prisma.fileChunk.findMany({ where: { id: { in: matches.map((m) => m.chunkId) } } });
    const snippets: string[] = [];
    let used = 0;
    for (const m of matches) {
        const row = rows.find((r) => r.id === m.chunkId);
        if (!row) continue;
        const text = `// ${m.path}:${row.startLine}-${row.endLine}\n${row.content}`;
        if (used + text.length > CHAR_BUDGET) break;
        snippets.push(text);
        used += text.length;
    }
    return { snippets };
}

/**
 * Optional, time-boxed context lookup. Never throws: any failure or timeout yields empty context,
 * so indexing problems can never block a review.
 */
export async function getContext(repositoryId: string, _branch: string, files: DiffFile[]): Promise<ContextResult> {
    if (process.env.REVIEW_CONTEXT === 'off') return { snippets: [], skippedReason: 'Codebase context is turned off.' };
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<ContextResult>((resolve) => {
        timer = setTimeout(
            () => resolve({ snippets: [], skippedReason: 'Codebase context was skipped: the lookup timed out.' }),
            TIMEOUT_MS,
        );
    });
    try {
        return await Promise.race([retrieve(repositoryId, files), timeout]);
    } catch (error) {
        logger.warn({ repositoryId, err: (error as Error).message }, 'Context retrieval failed; continuing without it');
        return { snippets: [], skippedReason: 'Codebase context was skipped: the lookup failed.' };
    } finally {
        clearTimeout(timer);
    }
}
