---
paths:
  - "services/review-worker/**"
  - "packages/ai/**"
---

# Review pipeline (review-worker, @repo/ai)

`services/review-worker` owns a review end to end in `src/pipeline/run-review.ts`: fetch PR + diff, parse, filter, optional context, LLM, validate lines, publish one GitHub review + sticky summary + check run. It also runs the stuck-run sweeper (`review-sweeper` queue, a BullMQ job scheduler, so only one instance sweeps).

## State machine and retries

- The webhook (`apps/server/.../handlers/pull-request.ts`) upserts `Review` and one `ReviewRun` per head SHA, marks older active runs `superseded`, and queues `review` with `reviewJobId(...)`.
- Run states: `queued → fetching → analyzing → publishing → completed`, or `failed` / `superseded`. `Review.status` mirrors the latest run.
- Retryable errors (429, 5xx, network, schema-invalid LLM output) are rethrown so BullMQ retries; permanent ones become `UnrecoverableError`. A provider retry-after (≤15 min) moves the job to delayed without spending an attempt. The final failure marks the run, the check run and the dashboard `failed`.
- Classification lives in `@repo/queue` (`isRetryable`, `retryAfterMs`, `PermanentError`); `src/pipeline/errors.ts` re-exports it and adds `SupersededError`.

## Line numbers and validation

- One source of truth for line numbers: `src/diff/parse.ts`.
- The model sees a numbered diff (`src/diff/render.ts`, `R  42 | + code`) and must quote the cited line.
- `src/review/validate.ts` keeps an issue inline only if its line is a RIGHT-side diff line holding the quoted code (snapping when it is off); the rest go to the summary's "Other observations".

## Idempotency and comment lifecycle

- Inline comments carry a hidden `<!-- reviewpilot:fp:<sha256> -->` marker (sha256 of path + normalized code + category) and are stored in `ReviewComment`. Markers already on GitHub are skipped, so retries and redeliveries never duplicate comments.
- The summary comment is found by `<!-- reviewpilot:summary -->` and updated in place.
- Later pushes are incremental (`src/review/scope.ts`): compare the last completed run's head with the new head; full review on force-push, a missing commit or 300+ files.
- After publishing, `src/pipeline/lifecycle.ts` resolves threads (GraphQL) only when the file changed in this push **and** the flagged code no longer exists at head; marks comments on files that left the PR `outdated`; reopens resolved threads whose issue returns. Needs the GitHub App permission Contents: read.
- The check conclusion counts all open issues across pushes, not just this push.
- `Review.review` and `Review.issues` are legacy mirrors; the dashboard reads `ReviewRun` / `ReviewComment` now.

## @repo/ai

- `reviewDiff()`: zod schema via `generateText` + `Output.object`; one repair retry, then throws `ReviewOutputError` (retryable).
- `summarizeBatches()` merges per-batch results when a PR exceeds `REVIEW_TOKEN_BUDGET`.
- Model from `AI_MODEL` (default `gemini-3.5-flash-lite`; Google retired `gemini-2.5-flash` for new keys). Edit the review prompt and output schema in `packages/ai/src/index.ts`.

## Repository config (`.reviewpilot.yml`)

`src/review/config.ts` parses and validates it (zod, strict: unknown keys invalidate the file). It is read from the PR's **base** commit so a PR cannot change its own rules. Keys: `enabled` (false → check run `skipped`, nothing posted), `ignore` globs (fed to `filterFiles`), `instructions` and `path_instructions` (passed to `reviewDiff({ instructions })` per batch), `max_files`. An invalid file falls back to the defaults and the summary shows the error.

## GitHub App

The worker signs in as the app with `GITHUB_APP_ID` and `GITHUB_BOT_PRIVATE_KEY` (literal `\n` sequences become newlines). Installation clients are cached in `src/github/app-client.ts`.

## Tuning (all optional)

`AI_MODEL`, `REVIEW_DRAFTS=true`, `REVIEW_CONTEXT=off`, `CONTEXT_TIMEOUT_MS` (10000), `REVIEW_TOKEN_BUDGET` (60000), `REVIEW_LLM_CONCURRENCY` (2), `REVIEW_WORKER_CONCURRENCY` (3).
