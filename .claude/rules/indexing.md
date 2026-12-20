---
paths:
  - "services/repo-indexer/**"
  - "services/review-worker/src/context/**"
  - "packages/redis/src/rate-limit*"
---

# Indexing and review-time context

## Indexer (`services/repo-indexer/src/sync/`)

- Indexes **only the default branch**: it is what PRs merge into, and indexing feature branches would re-embed the repo per branch. Pushes to other branches are ignored.
- Sync = git tree diff by blob SHA: one branch call + one recursive tree call, then a blob download only for files whose SHA differs from `IndexedFile.hash`. Renames and deletions fall out of the diff.
- Chunks: 120 lines, 20 overlap, 6000-char cap, blank lines kept so stored line numbers are real (`chunk.ts`). File filter in `filter.ts`.
- Embeddings: `embedTexts()` from `@repo/ai` (`gemini-embedding-001`, 1024 dims, batches of 100, `RETRIEVAL_DOCUMENT`).
- Pinecone: one namespace per repository, vector id `<IndexedFile.id>#<chunkIndex>`, small metadata (`repoId`, `branchId`, `path`, lines, `chunkId`). Chunk text lives in Postgres `FileChunk`, not Pinecone. The index must use 1024 dimensions.
- A file is marked `indexed` only after its vectors are stored; failures mark it `failed` and throw `PartialSyncError` so the retry redoes only those files.
- One sync per branch at a time (Redis lock `lock:index:<branchId>`; a second job is delayed).
- Quota exhaustion (e.g. Gemini's free daily embedding limit) parks the job until the provider's reset time, without spending an attempt (`WAITING_FOR_QUOTA` event, `RepoIndexingJob.nextRetryAt`).
- `purge` jobs delete a repo's namespace; the server queues them on repo removal and app uninstall, before deleting rows.
- `IndexJobData` is a union: `{ kind: 'sync', ... } | { kind: 'purge', repoId }`. Old jobs without `kind` are treated as sync.

## Rate limiting

`createRateLimiter(redis, 'gemini-embed', EMBED_RPM)` from `@repo/redis` is a Redis token bucket shared by every process. The indexer waits for tokens (`acquire`); review-time context never waits (`tryAcquire`) and skips context instead.

## Review-time context (`services/review-worker/src/context/retrieve.ts`)

Time-boxed (`CONTEXT_TIMEOUT_MS`), never throws, skipped when the default branch isn't indexed or `REVIEW_CONTEXT=off`. One batched `RETRIEVAL_QUERY` embedding for the top changed files, queries the repo namespace filtered by `branchId`, excludes files the PR changes, loads chunk text from `FileChunk`.

Tuning: `EMBED_RPM` (60), `INDEXER_CONCURRENCY` (2), `CONTEXT_TIMEOUT_MS` (10000).
