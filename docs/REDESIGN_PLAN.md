# ReviewPilot Redesign Plan

> **End goal:** when a pull request is opened or updated on a connected repository, ReviewPilot reliably posts an accurate AI code review on GitHub (a summary, inline comments on the correct lines, and a finished check run), and the dashboard shows the review's progress and result.

Everything in this plan is judged against that goal. Features that don't serve it (poems, sequence diagrams, analytics) are optional and come last.

## Progress

| Phase | Status | Notes |
|---|---|---|
| 0. Safety net | ✅ Done (2026-12-20) | Vitest runs from the root only (`pnpm test`); workspaces have no `test` script. Also fixed `apps/server`'s recursive `turbo run build` script and stopped `@repo/redis` logging its connection URL. |
| 1. End-to-end PR review | ✅ Code done, unit + integration tested | **Still to verify on a real repository** (A1/A2 "done when"). `services/pr-processor` and `services/ai-review-worker` are retired but still on disk (a running `pnpm dev` locked them); move them out of the workspace (see the last bullet below). |
| 2. Reliability and idempotency | ✅ Done | Sweeper runs as a BullMQ job scheduler (`review-sweeper`), so only one instance sweeps. |
| 3. Incremental reviews | ✅ Done (2026-12-20) | Integration test covers the "done when" scenario (push 2 fixes one issue and adds one). Needs the GitHub App permission **Contents: read** to check whether flagged code is gone. |
| 4. Indexing and context | ✅ Done (2026-12-20) | Integration-tested against the dev DB with fakes (incremental sync, stale-chunk removal, forced embedding failure + retry). **Re-index once**: old vectors sit in Pinecone's default namespace with chunk text in metadata; new ones go to one namespace per repo. The old default-namespace vectors can be deleted from the Pinecone console. |
| 5. Dashboard and streaming | ✅ Code done (2026-12-20) | API integration-tested against the dev DB; stream-ticket auth smoke-tested against the running streaming service. **The pages have not been checked in a browser yet** ("done when" needs a live review watched in the dashboard). |
| 6. Hardening, performance and delivery | ✅ Code done (2026-12-20) | CI steps pass locally (Biome, build, web type check and lint, 107 tests); the review-worker image was built and booted locally. CI itself has not run on GitHub yet, and `docker compose -f docker-compose.prod.yml up` has not been run end to end. Optional features: `.reviewpilot.yml` (enable, ignore, instructions, path instructions, max files); the PR description block and sequence diagram were not built. |

Deviations from the plan, and why:
- **Job id** is `review-{repoId}-{pr}-{sha}`, not `review:…`: BullMQ throws on `:` in custom ids.
- **`quote` field** added to the issue schema: the model copies the cited line, and validation only keeps a comment where that code actually is (snapping across the file, not only the hunk, when the quote matches). Matching is whitespace-insensitive plus ≥ 85% character similarity; a looser token match let `import { legacy }` match `import { logger }`.
- **"Already posted" comes from GitHub**, not only the DB: before posting, the worker reads the fingerprint markers of the bot's existing review comments (all pages). A crash between posting and saving can't cause duplicates.
- **`Output.object` instead of `generateObject`**: AI SDK v6 deprecates `generateObject`.
- **Legacy mirrors**: `Review.review` / `Review.issues` are still written so the current dashboard keeps working until Phase 5. `Review.status` keeps the legacy values (`pending | completed | failed`); the detailed state is on `ReviewRun.status`.
- **`create` webhook events are no longer handled**: branch creation also arrives as a `push` (with `before` = zeros), which now diffs against the default branch.
- **Event persistence moved in Phase 1** (planned for Phase 5): producers write `ReviewEvent` then publish; the streaming service only relays.
- **Resolution rule (Phase 3)**: a thread is resolved only when its file changed in the reviewed range **and** the flagged code line (stored in `ReviewComment.code`) no longer exists at the new head. "Fingerprint not reported again" is not enough: an incremental review never sees untouched code, so that rule would resolve real issues. Comments on files that left the PR become `outdated`. A resolved issue that is reported again reopens its thread (`unresolveReviewThread`) instead of posting a duplicate.
- **The check run reflects the whole PR**: its conclusion counts every open inline issue across pushes plus this run's other observations, so a critical issue from push 1 still fails the check after push 2. Annotations are only this run's (older line numbers may be stale).
- **Incremental scope is limited to files still in the PR diff**, so merging the base branch into the PR doesn't review unrelated files. The model sees the compare diff; comments are validated against the PR diff (GitHub only accepts lines of the PR diff).
- **Indexing syncs the branch's git tree (Phase 4)** instead of crawling or comparing: 1 branch call + 1 tree call, then a blob download only for files whose blob SHA differs from `IndexedFile.hash`. Renames and deletions fall out of the tree diff, so there is no separate compare path. First index of N files still costs about N blob calls (the plan's "3 calls per 100 files" would need the tarball endpoint; possible later), but every later sync downloads and embeds only changed files.
- **Only the default branch is indexed.** Indexing every feature branch would re-embed the whole repository per branch; reviews take context from the default branch (the code the PR merges into). Pushes to other branches are ignored by the indexer.
- **Pinecone: one namespace per repository**, vector id `<IndexedFile.id>#<chunkIndex>`. Deleting a file's vectors lists by id prefix (works on serverless, no metadata-filter delete needed); removing a repo or uninstalling the app queues a `purge` job that deletes the namespace.
- **Indexer authenticates as the GitHub App installation** (falls back to the owner's OAuth token for old jobs). One sync per branch at a time (Redis lock; a second job waits). Review-time context never waits for quota: if the shared embedding bucket is empty, the review runs without context.
- **Fixed on the way:** `connectRepository` queued index jobs without `branchId`/`jobId`, which crashed the old indexer.
- **Stream tickets (Phase 5)** are stateless HMAC tokens signed with `BETTER_AUTH_SECRET` (`packages/queue/src/stream-ticket.ts`), bound to one review, so the streaming service verifies them without a DB lookup. The plan's endpoint is `POST /api/stream-ticket` with `{ reviewId }` in the body.
- **Dashboard reads (Phase 5):** history is cursor-paginated by review id (newest first, `?repo`/`?status` filters); list items carry the latest run and open-issue counts by severity instead of summaries. Detail returns runs and comment states; summary comes from the latest run.
- **Fixed on the way (Phase 5):** `GET /api/review/:id` spread raw rows containing `BigInt` GitHub ids into the response, which `JSON.stringify` cannot serialize, so it failed for any review with a posted summary. Responses now use explicit shapes.
- **Re-index guard:** refused (409) while a job for the branch is pending/processing and was touched in the last 2 hours or waits for a quota reset; older stuck jobs don't block it.
- **Phase 6 delivery:** one root `Dockerfile` for every backend workspace (`--build-arg APP`), running under `tsx` because `@repo/ai` and `@repo/db` ship TypeScript source; images are ~1 GB because dev dependencies stay installed (a `pnpm deploy`-based slim image is possible later). `docker-compose.prod.yml` runs a one-shot `prisma db push` before the apps. The web app is not containerized (deploy it to Vercel).
- **Redis configuration unified (Phase 6):** `@repo/queue` forced TLS whenever `REDIS_URL` was set and passed it to BullMQ as an unsupported `url` option (so BullMQ silently used localhost), while `@repo/redis` ignored `REDIS_HOST`; both disabled TLS certificate checks. Now `redisConnectionOptions()` in `@repo/redis` serves every client, TLS only for `rediss://`, certificates verified unless `REDIS_TLS_INSECURE=true`.
- **`.reviewpilot.yml` is read from the base commit**, not the PR head, so a PR cannot disable or loosen its own review.
- **Biome scoped and enforced:** generated code, `legacy/` and the retired services are excluded; the rest was formatted once so `biome ci` passes in CI. Retired services are excluded from the pnpm workspace until their folders are moved.
- **To do:** with `pnpm dev` stopped, move `services/pr-processor` and `services/ai-review-worker` to `legacy/` (outside the workspace globs, so builds skip them), and delete them after a real-repo check. Until then, `pnpm build` fails on `ai-review-worker` because it uses the removed `generateCodeReview`.

---

## 1. Definition of done

A change counts as "working" only when all of these hold on a real test repository:

| # | Acceptance criterion |
|---|---|
| A1 | Opening a PR produces, within **3 minutes** for a PR of 500 changed lines or fewer: one check run that ends `success`, `neutral` or `failure` (never stuck `in_progress`), one summary comment, and inline comments. |
| A2 | Every inline comment sits on a line that is part of the diff and refers to the code it describes. GitHub never rejects a comment (no 422 errors). |
| A3 | Pushing new commits to the PR reviews **only the new changes**, updates the summary in place, does not repeat comments already posted, and marks fixed issues as resolved. |
| A4 | If any step fails (Gemini quota, GitHub outage, bad AI output), the system retries automatically. If it finally fails, the check run says **failed** with a reason and the dashboard shows `failed`. Nothing stays `pending` forever. |
| A5 | Re-delivering the same webhook or job never posts duplicate comments. |
| A6 | A review works even if repository indexing is unfinished or failing. Codebase context improves a review but is never required for one. |
| A7 | The dashboard shows each review's stages live and the final result without a manual refresh. |
| A8 | Webhooks with an invalid signature are rejected, and secrets and tokens never appear in logs or URLs. |

---

## 2. Why the current system fails

The bugs share a few root causes, which is why fixing them one at a time keeps failing.

### Root cause 1: no reliability layer
- BullMQ queues are created without `attempts` or `backoff` (`packages/queue/src/index.ts`), so any error drops the job. The retry logic described in the README never runs.
- Workers catch errors and return normally, so BullMQ treats failed work as done.
- There's no state machine: a review's status is guessed from whichever worker touched it last. A failure in the middle of the pipeline leaves reviews `pending` and check runs `in_progress` forever.

### Root cause 2: one review is split across five hops
`webhook → pr-review → pr-context → pr-ai-review → pr-issues + pr-comment`, spread across three services. The full diff and codebase context travel inside Redis job payloads at every hop. Each hop is another place to fail silently, and no single component owns the review from start to finish.

### Root cause 3: the review can't proceed without indexing
Context retrieval sits **in the middle** of the review path. If Pinecone or the embedding call fails, the context worker logs the error and never queues the AI review. Indexing is also fragile: errors are swallowed, file hashes are saved before success, and the job reports "completed" even when nothing was embedded.

### Root cause 4: unstructured AI output and guessed line numbers
- The prompt asks for JSON as plain text and contradicts itself about code formatting. A parse failure is saved as a *successful* review.
- The model sees a diff **without line numbers** but is asked for line numbers. The fallback line finder counts removed lines as new-file lines, so positions drift after any deletion.

### Root cause 5: publishing to GitHub isn't atomic
Inline comments are posted one by one, and any can fail with a 422. Check-run annotations reuse unverified lines, so a single bad line makes the **whole check-run update** fail. Deduplication compares the first 30 characters of AI-written text, which changes on every run.

### Root cause 6: observability and security gaps
- Review events are written to the database only by the streaming service. If it's down, the progress history is lost.
- The user's session token is sent in the SSE URL.
- Full webhook payloads, diffs and context are logged.
- Webhook signature checks use re-encoded JSON instead of the raw body, and skip the check entirely when the secret is missing.

---

## 3. Target architecture

```
GitHub ──webhook──▶ apps/server (ingress)
                      │ 1. verify HMAC on raw body
                      │ 2. store WebhookDelivery (dedupe by delivery id)
                      │ 3. respond 202 in under 1 s
                      ▼
                 BullMQ (Redis) ── review queue ──▶ services/review-worker  (new: merges pr-processor + ai-review-worker)
                      │                               ReviewRun state machine:
                      │                               queued → fetching → analyzing → publishing → completed
                      │                                                                       ↘ failed / superseded
                      │                               • fetch PR + diff (GitHub App installation token, cached)
                      │                               • parse diff into structured hunks with line numbers
                      │                               • optional context lookup (time-boxed, failure = continue)
                      │                               • LLM with schema-validated output, per-file batching
                      │                               • validate every issue against commentable lines
                      │                               • publish: ONE pull-request review + sticky summary + check run
                      │                               • write ReviewEvent rows, then publish to Redis pub/sub
                      │
                      └── index queue ──▶ services/repo-indexer  (background, never blocks reviews)
                                            • Git Trees API (1 call) + ref-aware blob fetch
                                            • batched embeddings, rate-limited, per-file status
                                            • Pinecone vectors with small metadata; full text in Postgres

services/streaming-service: relays Redis pub/sub to SSE only (no DB writes); authenticated with a short-lived ticket
apps/web: dashboard; reads events from the DB, then live via SSE; refetches the review when it reaches a final state
```

### What changes and why

| Decision | Reason |
|---|---|
| **Merge `pr-processor` and `ai-review-worker` into one `review-worker`** with in-process steps | One owner per review. No large payloads passed between queues. Failures are caught in one place and the check run is always finalized in a `finally` block. |
| **Persist a `ReviewRun` per head commit** (`repositoryId + prNumber + headSha`, unique) | Keeps history, makes jobs idempotent, and lets a new push mark the older run `superseded`. |
| **Context is optional and time-boxed (10 s)** | Meets A6. Indexing problems can no longer block reviews. |
| **Structured diff model** (file → hunks → lines with `newLine`/`oldLine`/`type`) | One source of truth for line numbers, used both for the prompt and for validating comments. |
| **Line-numbered diff in the prompt, schema-validated output** (`generateObject` + zod) | The model sees the real line numbers. Invalid output is rejected and retried instead of saved as success. |
| **Publish with one `pulls.createReview` call** | All inline comments are posted together and the author gets one notification. Invalid positions are filtered out first, so there are no 422 errors. |
| **Sticky summary comment** found by a hidden marker `<!-- reviewpilot:summary -->` | Updated in place on every run instead of posted once and never refreshed. |
| **Fingerprints stored in a `ReviewComment` table** | Reliable deduplication and resolution across pushes (A3, A5). |
| **Workers write events to the DB first, then publish** | The progress history survives even when the streaming service is down. |
| **Retries come from BullMQ** (`attempts: 5`, exponential backoff, rate-limit aware) | Meets A4. When retries run out, the run moves to `failed` and the check run says so. |

---

## 4. Data model changes (`packages/db/prisma/schema.prisma`)

```prisma
model Review {                // one per PR (the existing table, kept)
  id            String   @id @default(cuid())
  repositoryId  String
  prNumber      Int
  prTitle       String
  prUrl         String
  status        String   // mirrors the latest run's status
  latestRunId   String?
  runs          ReviewRun[]
  comments      ReviewComment[]
  @@unique([repositoryId, prNumber])
}

model ReviewRun {             // NEW: one per head SHA
  id             String   @id @default(cuid())
  reviewId       String
  headSha        String
  baseSha        String   // for incremental runs: the previously reviewed SHA
  kind           String   // full | incremental
  status         String   // queued | fetching | analyzing | publishing | completed | failed | superseded
  attempt        Int      @default(0)
  checkRunId     BigInt?
  summary        String?  @db.Text
  stats          Json?    // { critical, warning, suggestion, filesReviewed, tokens, durationMs }
  error          String?  @db.Text
  startedAt      DateTime?
  finishedAt     DateTime?
  events         ReviewEvent[]
  @@unique([reviewId, headSha])
}

model ReviewComment {         // NEW: every inline comment we post
  id              String  @id @default(cuid())
  reviewId        String
  runId           String
  fingerprint     String  // sha256(path + normalized code snippet + category)
  path            String
  line            Int
  severity        String
  body            String  @db.Text
  githubCommentId BigInt?
  threadNodeId    String?
  state           String  // open | resolved | outdated
  @@unique([reviewId, fingerprint])
}

model WebhookDelivery {       // NEW: idempotent webhook ingestion
  id         String   @id      // X-GitHub-Delivery header
  event      String
  action     String?
  receivedAt DateTime @default(now())
  status     String   // queued | ignored | error
}
```

Other schema changes:
- `ReviewEvent` gets a `runId` and an auto-increment `seq` so the client can deduplicate events and keep them in order.
- `Review.issues String[]` (JSON strings) is replaced by `ReviewComment` rows.
- `FileChunk.embedding Bytes` is **dropped**. It currently stores `Buffer.from(float[])`, which truncates every float to a byte, so the data is garbage. Vectors live in Pinecone.
- `IndexedFile` gets `status` (`pending | indexed | failed`) and `error`. The hash counts only when `status = indexed`.

---

## 5. Implementation phases

Each phase ends with something demonstrable and checked against the acceptance criteria. Don't start a phase before the previous one passes.

### Phase 0: Safety net (about 1 day)
**Goal:** be able to change code without guessing.

- [x] Add **Vitest** at the root (`pnpm test`) with a `test` script in each workspace (replacing the npm placeholder scripts).
- [x] Add `fixtures/`: real recorded webhook payloads (`pull_request.opened`, `.synchronize`, `installation.created`, `push`) and sample diffs (additions only, deletions, renames, multi-hunk, binary file, very large file).
- [x] Add `scripts/replay-webhook.mjs`, which signs a fixture with `GITHUB_BOT_WEBHOOK_SECRET` and POSTs it to `localhost:5001`, for repeatable local end-to-end tests without opening real PRs.
- [x] Remove dead code: `packages/kafka` (unused) and the unused `createWebhook` helper with its `GITHUB_WEBHOOK_SECRET`/`PUBLIC_URL` settings.
- [x] Fix the `packages/db/src/index.ts` import extension so `pnpm build` passes for all services.
- [x] Stop logging payloads: remove `logger.info({ body: req.body })` and `logger.info({ reviewMessage })`, and log ids only.

**Done when:** `pnpm build` and `pnpm test` pass, and replaying a fixture reaches the server.

### Phase 1: Make PR review work end-to-end (core MVP, about 4–5 days)
**Goal:** criteria A1, A2 and A8 on a fresh PR.

**1.1 Webhook ingress** (`apps/server/src/modules/webhook/`)
- [x] Mount the webhook route with `express.raw({ type: 'application/json' })` and verify the HMAC on the **raw bytes**. Compare lengths before `timingSafeEqual`.
- [x] **Fail closed**: refuse to start, or return 500 with a clear log line, if `GITHUB_BOT_WEBHOOK_SECRET` is missing.
- [x] Insert a `WebhookDelivery` row (on conflict, do nothing). If it already exists, return 200 without doing anything.
- [x] Handle `pull_request` actions `opened`, `reopened`, `ready_for_review` and `synchronize`. Skip draft PRs (configurable).
- [x] Respond `202` immediately and do all heavy work in the worker.
- [x] Fix the installation handler: use `installation.id` (currently `installation.installationId`, which is undefined).
- [x] Split handlers into `handlers/installation.ts`, `handlers/pull-request.ts` and `handlers/push.ts`.

**1.2 New `services/review-worker`** (replaces `pr-processor` and `ai-review-worker`)
- [x] `github/app-client.ts`: installation-token cache (tokens last 1 hour; refresh at 50 minutes) using `@octokit/auth-app`'s built-in cache.
- [x] `pipeline/run-review.ts`: the state machine. Each step updates `ReviewRun.status` and emits an event. A `try/finally` **always** finalizes the check run.
- [x] Steps:
  1. `fetch`: PR metadata and diff (`application/vnd.github.v3.diff`). Abort with `superseded` if the PR head has moved past this run's SHA.
  2. `parse`: `diff/parse.ts` turns the diff into `{ path, status, hunks: [{ lines: [{ type, oldLine, newLine, content }] }] }`, using the `parse-diff` package or a small tested parser.
  3. `filter`: drop lockfiles, generated code, minified files, binary and vendored files, and files over the size limit.
  4. `context` (optional): see Phase 4. Wrapped in `Promise.race` with a 10 s timeout; any error yields an empty context.
  5. `analyze`: see 1.3.
  6. `validate`: keep an issue only if `(path, line)` is a commentable line on the RIGHT side of the diff. If the line is off by a few, snap to the nearest commentable line in the same hunk that contains the cited code. Otherwise move the issue to the summary under "Other observations".
  7. `publish`: see 1.4.
- [x] Concurrency: one active run per PR, enforced with a BullMQ job id (`review:{repoId}:{pr}:{sha}`) plus a check of the run's status.

**1.3 LLM analysis** (`packages/ai`)
- [x] Replace free-text JSON with **`generateObject` and a zod schema**:
  ```ts
  const Issue = z.object({
    path: z.string(), line: z.number().int().positive(),
    severity: z.enum(['critical', 'warning', 'suggestion']),
    category: z.enum(['bug', 'security', 'performance', 'maintainability', 'style']),
    title: z.string().max(120), explanation: z.string(),
    suggestedFix: z.string().optional(),   // plain code, no fences
  });
  const ReviewOutput = z.object({ summary: z.string(), walkthrough: z.array(z.object({ path: z.string(), change: z.string() })), issues: z.array(Issue) });
  ```
- [x] Render the diff for the model **with line numbers**, for example `R  42 | + const x = ...` and `L  17 | - old line`, and instruct the model to cite only `R` line numbers that appear in the diff.
- [x] **Token budget**: estimate tokens per file. If the whole diff fits (about 60k tokens), make one call. Otherwise batch files into groups and review them with a concurrency limit (2–3), then merge the results and run one cheap "summary of summaries" call.
- [x] Hard limits: skip any single file over 1,500 changed lines and mention it in the summary. Cap the total number of reviewed files at 50 for now.
- [x] Remove the contradictory formatting instructions and the poem and sequence diagram (they can come back in Phase 6 as an option).
- [x] Make the model and provider configurable (`AI_MODEL`, default `gemini-2.5-flash`) behind one `reviewDiff()` interface, so switching providers is a config change.
- [x] Schema failure: retry once with the validation error included in the prompt. If it fails again, **throw**. Never save a fake success.

**1.4 Publishing to GitHub**
- [x] **One** `pulls.createReview({ commit_id: headSha, event: 'COMMENT', comments: [...] })` with all validated inline comments (at most 50; the rest go into the summary).
- [x] Sticky summary: find the bot's comment containing `<!-- reviewpilot:summary -->`, then update it or create it. Include the counts, a per-file walkthrough, out-of-diff observations, and "reviewed commit `abc1234`".
- [x] Check run: create it `in_progress` at the start, and finish it with:
  - `failure` if there are critical issues, `neutral` if there are warnings, `success` otherwise.
  - `failure` with title "ReviewPilot could not complete the review" and the reason if the run failed.
  - Annotations only from **validated** lines, at most 50 per request. Send extra annotations in follow-up updates of 50 each.
- [x] Drop the PR-description editing. It currently corrupts author text with a greedy pattern. If wanted, restore it later as an opt-in hidden-marker block.

**1.5 Queue defaults** (`packages/queue`)
- [x] Default job options: `attempts: 5`, `backoff: { type: 'exponential', delay: 30_000 }`, `removeOnComplete: { age: 86400 }`, `removeOnFail: { age: 7 * 86400 }`.
- [x] Workers **rethrow** errors that can be retried (429, 5xx, network) and wrap permanent ones in `UnrecoverableError` (BullMQ's built-in signal not to retry).
- [x] When the final attempt fails, set the run to `failed`, finish the check run as failed and emit `REVIEW_FAILED`.
- [x] Export queue names and job payload types from `@repo/queue` (`QUEUES.review`, `QUEUES.index`) instead of string literals in each file.

**Done when:** replaying `pull_request.opened` against a test repo produces a finished check run, one summary and correctly placed inline comments, and A1, A2 and A8 pass. Unit tests cover the diff parser, line rendering, issue validation and line snapping, the check-run conclusion mapping and webhook signature verification.

### Phase 2: Reliability and idempotency (about 2 days)
**Goal:** criteria A4 and A5.

- [x] New pushes: when `synchronize` arrives, mark any run of the same PR in `queued`/`fetching`/`analyzing` as `superseded`. The worker checks for this between steps and stops early.
- [x] Every publish step is idempotent:
  - Comments are stored in `ReviewComment` before posting (`unique(reviewId, fingerprint)`).
  - On retry, skip fingerprints that already have a `githubCommentId`.
  - The summary is an update by marker, so retries are naturally safe.
- [x] Rate-limit handling: on a GitHub `403`/`429` with `retry-after`, delay the job accordingly instead of burning attempts.
- [x] A sweeper job every 10 minutes that finishes stuck runs (no update for 30 minutes) as `failed`.
- [x] Add **Bull Board** at `/admin/queues` (development only) to inspect jobs.

**Done when:** replaying the same webhook 5 times yields one review, and simulated Gemini 429s and GitHub 502s eventually succeed or end in a clear failed state.

### Phase 3: Incremental reviews and comment lifecycle (about 2–3 days)
**Goal:** criterion A3.

- [x] For `synchronize`: set `baseSha` to the last completed run's `headSha`, fetch `repos.compareCommits(baseSha...headSha)` and review only those changes (`kind: 'incremental'`). Fall back to a full review after a force-push (the base isn't an ancestor) or when more than 300 files changed.
- [x] Fingerprint = `sha256(path + normalizedCodeLine(s) + category)`, normalized for whitespace and independent of the AI's wording.
- [x] After publishing a run, for each `open` `ReviewComment` on a file touched by this run whose fingerprint isn't present anymore, resolve the thread via GraphQL `resolveReviewThread` and set it `resolved`.
- [x] The summary comment is updated with cumulative totals and a "changes since last review" section.

**Done when:** push 1 posts issues, push 2 fixes one and introduces one, the fixed thread gets resolved, one new comment appears, and nothing is duplicated.

### Phase 4: Indexing and context, rebuilt (about 3–4 days)
**Goal:** useful context without risk to reviews (A6), and indexing that doesn't burn quota.

**Fetching** (`services/repo-indexer/src/lib/github.ts`)
- [x] Replace the recursive `getContent` calls (one API call per directory plus one per file) with `git.getTree({ tree_sha: <branch head>, recursive: true })`, which takes 1 call, then fetch blobs with a concurrency limit of 8. Always pass the **branch ref** (it currently always reads the default branch).
- [x] Apply filters before fetching: excluded paths, extensions and sizes (data files are already excluded; keep the 256 KB cap).
- [x] Renamed files: delete the old path's records and vectors.

**Chunking and embedding** (`embedding.ts`)
- [x] Keep blank lines (they're currently dropped, which breaks line numbers). Chunk by about 120 lines with 20 lines of overlap, or by top-level function or class boundaries if practical. Store real `startLine`/`endLine`.
- [x] Use `embedMany` with batches of up to 100 and pass `providerOptions.google.outputDimensionality = 1024` and `taskType` (`RETRIEVAL_DOCUMENT` for indexing, `RETRIEVAL_QUERY` for search).
- [x] Add a **token-bucket rate limiter** shared through Redis, configurable to the Gemini tier (default 60 requests per minute).
- [x] Mark a file `indexed`, with its hash, **only after** its vectors are upserted. On failure set `failed` and **throw** a retryable error so BullMQ retries.
- [x] Pinecone metadata: `{ repoId, branch, path, startLine, endLine, chunkId }` only. Keep metadata small, under Pinecone's 40 KB per-record limit; the full chunk text stays in Postgres (`FileChunk.content`) and is loaded by `chunkId` after search.
- [x] Before re-indexing a changed file, delete its old vectors by `path` so stale chunks don't linger.
- [x] When a repository is removed or the app uninstalled, delete the repo's vectors from Pinecone.

**Retrieval** (used by the review worker)
- [x] Build the search query from the **changed code** (hunk contents and symbol names), not the PR title. Use one query per changed file, at most 5 files, top 3 results each, deduplicated, with a total budget of about 8k tokens.
- [x] Only use context when the branch's `indexingStatus = indexed`. Otherwise skip it and say so in the summary.

**Done when:** indexing a 300-file repo uses about 3 API calls per 100 files plus batched embeddings, finishes without 429 storms, a forced embedding failure leaves the files `failed` and they're retried, and reviews still complete with indexing turned off.

### Phase 5: Dashboard and streaming (about 2 days)
**Goal:** criterion A7.

- [x] Workers insert `ReviewEvent(runId, seq, ...)` and then `PUBLISH`. The streaming service **only relays** and doesn't write to the DB.
- [x] SSE authentication: the web app gets a short-lived (60 s) signed ticket from `POST /api/stream-ticket` and connects with `?ticket=`. Session tokens no longer go in URLs.
- [x] `use-review-events.ts`:
  - Load saved events, then connect to the stream.
  - Deduplicate by `seq` and **merge** instead of replacing (this fixes the race that loses or duplicates events).
  - Stop reconnecting once the run is in a final state, and use backoff (1 s, 2 s, 4 s … 30 s) otherwise.
- [x] On `REVIEW_COMPLETED`/`REVIEW_FAILED`, call `queryClient.invalidateQueries(['review', id])` and `['review-history']`, so the page updates without a refresh.
- [x] `GET /api/review/history`: paginate with a cursor and return list fields only, without the full summary text or comments.
- [x] `GET /api/review/stats`: compute counts in SQL (`groupBy`) instead of loading every review into memory.
- [x] Review detail page: show the run history (one entry per pushed commit) and comments with their open, resolved or outdated state.
- [x] Repositories page: show each branch's indexing status and a **Re-index** button (`POST /api/github/repos/:id/reindex`). Make sorting and pagination real.

**Done when:** a review's stages appear live, the page updates on completion, and reloading in the middle of a review shows the same history.

### Phase 6: Hardening, performance and delivery (about 2–3 days)
- [x] Landing page: the hover animation loop in `hooks/useCssFallback.ts` runs `requestAnimationFrame` forever and rewrites a full-screen mask every frame, even when idle. Stop it once the reveal is near 0 and the pointer has left, and restart it on hover.
- [x] Remove unused heavy dependencies from `apps/web` (`three`, `@react-three/fiber`, `@react-three/drei` are installed but never imported).
- [x] Dockerfiles for `server`, `review-worker`, `repo-indexer` and `streaming-service`, plus a `docker-compose.prod.yml`.
- [x] CI (GitHub Actions): install, build, Biome check and tests on every PR.
- [~] Optional features, behind per-repo settings (done: `.reviewpilot.yml` with enable, path ignore list, instructions; not done: PR description block, sequence diagram, per-repo draft reviews): PR description block, sequence diagram, review on draft PRs, path ignore list (`.reviewpilot.yml` in the repo).
- [x] Update `README.md`, `CLAUDE.md` and `docs/architecture.excalidraw` to match the new architecture.

---

## 6. Bug list mapped to phases

Every problem found in the code review, and the phase that removes it:

| # | Bug (current code) | Location | Fixed in |
|---|---|---|---|
| 1 | Failed embeddings swallowed; hash saved first, so files are never re-indexed | `repo-indexer/src/lib/embedding.ts:72,147` | P4 |
| 2 | No queue retries; the README's retry mechanism never runs; jobs stuck `pending` | `packages/queue/src/index.ts`, `repo-indexer/src/index.ts:283` | P1.5 |
| 3 | A context-retrieval failure never queues the AI review, so the review is stuck | `repo-indexer/src/index.ts:133` | P1.2 (context optional) |
| 4 | The line finder counts removed lines as new lines, so comments drift | `ai-review-worker/src/index.ts:212` | P1.2, P1.3 |
| 5 | Check-run annotations use unverified lines and out-of-diff files; the update fails and the check stays in progress | `ai-review-worker/src/index.ts:482` | P1.4 |
| 6 | Critical-only reviews get a ✅; failed reviews get a ✅ | `ai-review-worker/src/index.ts:480,551` | P1.4 |
| 7 | An AI JSON parse failure is saved as a completed review | `packages/ai/src/index.ts:113` | P1.3 |
| 8 | The webhook HMAC is computed over re-encoded JSON, not the raw body; a length mismatch throws a 500; a missing secret skips verification | `webhook/route.ts:16,23,24` | P1.1 |
| 9 | `installation.installationId` is undefined on install | `webhook/route.ts:147` | P1.1 |
| 10 | Push/create jobs pass the DB installation id instead of GitHub's | `webhook/route.ts:330,412` | P1.1 |
| 11 | `create` events read nonexistent `commits`, so the SHA is empty | `webhook/route.ts:264` | P1.1, P4 |
| 12 | Branch-deletion pushes (`after = 000…`) create indexing jobs | `webhook/route.ts:346` | P1.1 |
| 13 | Full webhook bodies, diffs and context are logged | `webhook/route.ts:113`, `ai-review-worker:261`, `repo-indexer:81` | P0 |
| 14 | The PR-description pattern can delete the author's text and never updates its own block | `ai-review-worker/src/index.ts:85` | P1.4 (removed) |
| 15 | The summary is posted once and never updated on later pushes | `pr-processor/src/index.ts:534` | P1.4, P3 |
| 16 | Deduplication and resolution rely on the first 30 characters of AI text | `pr-processor/src/index.ts:465–476` | P3 |
| 17 | Comment listing isn't paginated (100 maximum) | `pr-processor/src/index.ts:451,531` | P3 |
| 18 | Each push overwrites the stored review, losing history | `pr-processor/src/index.ts:217` | P1 (`ReviewRun`) |
| 19 | The prompt contradicts itself on code formatting; there's no diff size limit | `packages/ai/src/index.ts:55,70–80` | P1.3 |
| 20 | Indexing makes one API call per directory and per file, sequentially; ignores the branch ref | `repo-indexer/src/lib/github.ts` | P4 |
| 21 | One embedding call and one DB insert per chunk; loads all chunks just to compare a hash | `embedding.ts:63–70,118` | P4 |
| 22 | `Buffer.from(float[])` stores garbage embeddings in Postgres | `embedding.ts:124` | P4 (column dropped) |
| 23 | Chunking skips blank lines, so line numbers are wrong; vector ids can collide when a chunk fails | `embedding.ts:34,146` | P4 |
| 24 | Pinecone metadata stores the full 500-line chunk (40 KB limit), so a whole batch upsert can fail | `embedding.ts:142` | P4 |
| 25 | Stale vectors are never deleted (changed or renamed files, removed repos) | `embedding.ts`, `webhook/route.ts:175,205` | P4 |
| 26 | Events are only saved by the streaming service | `streaming-service/src/index.ts:103` | P5 |
| 27 | The session token is sent in the SSE URL | `apps/web/lib/use-review-events.ts:90` | P5 |
| 28 | Saved and live events race (replaced or duplicated); reconnects forever after completion | `use-review-events.ts:51–75,120` | P5 |
| 29 | The review page doesn't refresh when a review completes (5-minute stale time, no invalidation) | `review-history/[id]/_components/review-content.tsx:36` | P5 |
| 30 | History returns every review with its full text and no pagination; stats loads everything into memory | `apps/server/src/modules/review/service.ts:35,67` | P5 |
| 31 | A new installation token is fetched for every job (no caching) | `pr-processor:89`, `ai-review-worker:38` | P1.2 |
| 32 | The landing page animation loop runs at 60 fps forever and repaints a full-screen mask | `apps/web/hooks/useCssFallback.ts:28` | P6 |

---

## 7. Testing strategy

| Level | What | Tools |
|---|---|---|
| Unit | Diff parser, numbered-diff renderer, issue validation and line snapping, fingerprinting, check-run conclusion mapping, HMAC verification, token budgeting and batching | Vitest + fixtures |
| Integration | Review pipeline with GitHub mocked (record the exact `createReview`/`checks.update` calls) and the LLM stubbed with fixed outputs, including invalid ones | Vitest + `msw` (mock HTTP server) |
| Failure injection | Gemini 429, GitHub 502, schema-invalid output, a force-push in the middle of a run, duplicate webhook delivery | Integration suite |
| End-to-end | A sandbox GitHub repo with scripted PR scenarios: add code with an obvious bug, push a fix, force-push, a large PR | Manual checklist, then a nightly CI job |

Each phase's "done when" line is the checklist to run before moving on.

---

## 8. Risks and open questions

| Risk or question | Mitigation or decision needed |
|---|---|
| Gemini free-tier limits (requests per minute and per day) are tight for embeddings and large PRs | Rate limiter plus batching (P4); the review path makes 1–4 LLM calls per PR. Consider a paid tier or a different model through the `AI_MODEL` setting. |
| Review quality depends on the model | The provider-agnostic `reviewDiff()` interface lets you compare models on the same fixtures. |
| More services means harder deployment | The redesign goes from 4 workers to 2 (review-worker, repo-indexer); the web app, server and streaming can run as 3 small processes. |
| Migrating existing data | Development data only so far: reset the database with `prisma migrate reset` instead of writing migrations of old rows. |
| Should drafts be reviewed? Comment limit per PR? | Defaults: drafts skipped, 50 inline comments; make both configurable in P6. |

---

## 9. Suggested order of work

1. Phase 0, then Phase 1: this alone delivers the end goal for new PRs.
2. Phase 2: makes it trustworthy.
3. Phase 3: makes later pushes behave well.
4. Phases 4 and 5 (can run in parallel): better context and a live dashboard.
5. Phase 6: polish and deployment.

Estimated total: about 16–20 working days for one developer.
