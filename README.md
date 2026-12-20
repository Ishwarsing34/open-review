# ReviewPilot

**AI code review for GitHub pull requests.** Install the GitHub App on a repository, open a pull request, and ReviewPilot posts a review: inline comments on the exact lines that need attention, a summary that updates in place on every push, and a check run that can block a merge on critical issues. A dashboard shows each review's progress live.

TypeScript monorepo: Express, BullMQ on Redis, Postgres with Prisma, Gemini through the Vercel AI SDK, Pinecone, and a Next.js 16 dashboard.

**Guides:** [Using ReviewPilot](docs/USAGE.md) (for people whose pull requests it reviews) · [Run locally](#run-locally) · [Deploy](#deploy) · [Design log](docs/REDESIGN_PLAN.md)

## Screenshots

These come from real runs: ReviewPilot reviewing [its own redesign pull request](https://github.com/Ishwarsing34/open-review/pull/6).

**An inline comment on the line it is about**, with a severity, a category and a suggested fix:

<img src="docs/screenshots/github-inline-comment.png" alt="ReviewPilot inline comment on a pull request diff, flagging a TypeScript bug with a suggested fix" width="720">

**The summary comment**, updated in place on every push. This one is from an incremental review of a second push:

<img src="docs/screenshots/github-summary.png" alt="ReviewPilot summary comment showing changes since the last review and open issues by severity" width="720">

**The check run**: one warning gives a neutral result; a critical issue would fail it and can block the merge:

<img src="docs/screenshots/github-check-run.png" alt="ReviewPilot check run on GitHub reporting 0 critical, 1 warning, 0 suggestions" width="900">

**The dashboard.** Review history:

<img src="docs/screenshots/dashboard-history.png" alt="Dashboard review history with pull request cards, statuses and open issue counts" width="900">

A review's detail page: one entry per reviewed commit (full or incremental), the stage-by-stage trace streamed live while a review runs, the summary and the comments with their state:

<img src="docs/screenshots/dashboard-review.png" alt="Dashboard review detail with run selector, timed trace of pipeline stages, summary and comments" width="900">


## What it does

- **Reviews every push.** The first review covers the whole PR. Later pushes review only what changed since the last reviewed commit, falling back to a full review after a force-push or rebase.
- **Comments land on the right line.** The model sees a numbered diff and must quote the line it cites. A validator places a comment only if that line exists on the right side of the diff and holds the quoted code; otherwise the issue moves to the summary instead of becoming a misplaced comment.
- **Never repeats itself.** Each comment carries a fingerprint. Retries, webhook redeliveries and re-reviews skip anything already on GitHub.
- **Keeps threads tidy.** When a push removes the flagged code, its thread is resolved; if the issue comes back, the same thread is reopened instead of a duplicate being posted.
- **Knows the codebase.** The default branch is indexed into Pinecone, and the review gets related code from the repository as context. Context is time-boxed and optional: indexing problems never block a review.
- **Configurable per repository** with a `.reviewpilot.yml` (path ignores, review guidance, an off switch), read from the base branch so a PR can't loosen its own review.
- **Live dashboard:** review history, per-run stage timelines streamed over SSE, comment states (open, resolved, outdated), and repository indexing status with a Re-index button.

## Architecture

```mermaid
flowchart LR
    GH[GitHub] -- webhooks --> S[apps/server<br/>webhook receiver + REST API]
    S -- review jobs --> Q[(Redis<br/>BullMQ queues)]
    S -- index jobs --> Q
    Q --> RW[services/review-worker]
    Q --> RI[services/repo-indexer]
    RW -- reviews, comments, check runs --> GH
    RW -- LLM --> AI[Gemini]
    RW -- context query --> PC[(Pinecone)]
    RI -- git tree + blobs --> GH
    RI -- embeddings --> AI
    RI -- vectors --> PC
    RW & RI & S --> DB[(Postgres)]
    RW -- progress events --> PS[(Redis pub/sub)]
    PS --> SS[services/streaming-service<br/>SSE relay]
    SS --> W[apps/web<br/>Next.js dashboard]
    W -- REST --> S
```

| Process | Responsibility |
|---|---|
| `apps/server` | Verifies webhook signatures over the raw body, deduplicates deliveries, records each PR head commit as a review run and queues it. Serves the dashboard's REST API. |
| `services/review-worker` | Runs a review end to end as a state machine (`queued → fetching → analyzing → publishing → completed`), with retries for transient failures and a sweeper for stuck runs. |
| `services/repo-indexer` | Keeps a Pinecone index of each repository's default branch in sync, embedding only files whose content changed. |
| `services/streaming-service` | Relays progress events from Redis pub/sub to browsers over Server-Sent Events. Stateless. |
| `apps/web` | Dashboard: review history, live run timelines, comments, repository management. |

An editable version of the system diagram is in [`docs/architecture.excalidraw`](docs/architecture.excalidraw) (open it at [excalidraw.com](https://excalidraw.com)).

Shared packages: `@repo/db` (Prisma schema and client), `@repo/queue` (queue names, job types, retry classification, event publisher, stream tickets), `@repo/redis` (connections, pub/sub, distributed rate limiter), `@repo/ai` (review prompt and schema, embeddings), `@repo/logger`, `@repo/types`.

### Life of a pull request

```mermaid
sequenceDiagram
    participant GH as GitHub
    participant S as server
    participant Q as Redis (BullMQ)
    participant W as review-worker
    participant L as Gemini
    participant B as Browser

    GH->>S: pull_request (opened / synchronize)
    S->>S: verify HMAC, dedupe delivery, upsert Review + ReviewRun(headSha)
    S->>Q: review job (id = repo-pr-headSha)
    Q->>W: job
    W->>GH: create check run (in progress)
    W->>GH: fetch PR, diff (or compare since last reviewed commit)
    W->>W: parse diff, filter files, apply .reviewpilot.yml
    W->>L: numbered diff (+ repo context) → structured issues
    W->>W: validate lines, fingerprint, skip what is already posted
    W->>GH: one review with inline comments
    W->>GH: resolve / reopen threads, update the sticky summary
    W->>GH: complete check run (failure on critical issues)
    W-->>B: progress events (DB, then pub/sub → SSE)
```

## Engineering decisions

**Line numbers have one source of truth.** LLMs are unreliable at counting lines. The diff parser assigns every line its real old/new number, the prompt shows those numbers, and the model must quote the line it means. The validator checks the quote against that line (whitespace-insensitive, with a strict similarity fallback) and snaps to a nearby line when the quote sits a few lines off. Anything that can't be placed goes to the summary's "Other observations", so GitHub never rejects the review for an invalid line.

**Idempotent by construction.** A webhook can be delivered twice, a job can be retried after posting half its comments, and a user can push again mid-review. So: deliveries are deduplicated by GitHub's delivery id; the BullMQ job id is derived from the head commit; each comment's hidden marker holds `sha256(path + normalized code + category)`, and the worker skips markers already on the PR; the summary is found by its own marker and edited, never re-posted. A newer push marks older runs `superseded`, and the worker checks for that between stages.

**Errors are classified, not just caught.** Rate limits, 5xx responses, network failures and schema-invalid model output are retried with exponential backoff, honoring the provider's retry-after (including Gemini's "retry in 21h34m" hint, which only appears in the error text). Permanent failures (closed PR, missing permissions) fail fast. The final failure marks the run, the check run and the dashboard, so nothing stays "in progress" forever; a sweeper catches runs whose worker died.

**Incremental reviews without losing track of old issues.** A push is reviewed against the last *reviewed* commit, not the PR base. A thread is resolved only when its file changed in this push **and** the flagged code no longer exists at the new head. "The model didn't report it again" is not evidence of a fix, because an incremental review never sees untouched code. The check conclusion counts open issues across all pushes.

**Indexing that respects quotas.** Sync diffs the git tree by blob SHA: one tree call, then downloads only changed files. Chunks are embedded in batches of 100 behind a Redis token bucket shared by every process. A file is marked indexed only after its vectors are stored, and failed files are retried individually. Review-time context never waits for quota: if the bucket is empty, the review runs without context and says so.

**Live progress without lost or duplicated events.** Every event is written to Postgres with a global sequence number before it is published. The browser loads saved events and the live stream in either order and merges them by sequence number; each reconnect refetches history to fill gaps. The SSE connection authenticates with a 60-second signed ticket bound to one review, so session tokens never appear in URLs.

## Repository configuration

Add `.reviewpilot.yml` to the default branch (all keys optional):

```yaml
enabled: true                 # false: no comments; the check run reports "skipped"
ignore:                       # extra paths to skip (lockfiles, assets and generated code are skipped already)
  - "docs/**"
  - "**/*.snap"
instructions: |               # guidance for every review of this repository
  We use Result types instead of throwing exceptions.
path_instructions:            # guidance for matching files only
  - path: "src/api/**"
    instructions: "Every handler must validate its input with zod."
max_files: 50                 # review at most this many files per run
```

An invalid file falls back to the defaults, and the summary says what was wrong.

## Testing

`pnpm test` runs 100+ Vitest tests from the repository root:

- **Unit:** diff parsing (renames, binaries, CRLF, `\ No newline`), line validation and snapping, fingerprints, batching, summary formatting, retry classification, chunking, sync planning, repository config, stream tickets.
- **Integration**, against real Postgres and Redis with GitHub, Gemini and Pinecone faked: the full review pipeline (happy path, duplicate jobs, retries until final failure, superseded runs, incremental pushes that resolve and reopen threads, force-push fallback, repository config), indexer sync (incremental, stale chunks, forced embedding failures and retry), the dashboard API (cursor pagination, aggregates, ownership), and the distributed rate limiter.

CI (GitHub Actions) runs Biome, the build, the web type check and lint, and the tests on every pull request, and builds the Docker images.

## Run locally

**You need:** Node 24, pnpm 10 (`corepack enable`), Docker Desktop, and accounts for GitHub, Google AI Studio and Pinecone.

### 1. Install and start infrastructure

```sh
pnpm install
pnpm infra                            # Redis :6379, Redis Commander :8081, Postgres :5444
cp .env.example .env                  # then fill it in (step 2)
pnpm --filter @repo/db db:push        # create the database tables
```

### 2. Fill in `.env` at the repo root

`.env.example` lists every variable. `pnpm dev` copies the root `.env` into each app and service (`pnpm env:sync` does it on demand).

- **Pinecone:** create an index with **dimension 1024** and metric **cosine**; put its name in `PINECONE_INDEX`.
- **Gemini:** create an API key at https://aistudio.google.com/apikey.
- **GitHub OAuth App** (dashboard sign-in): https://github.com/settings/developers, callback URL `http://localhost:3000/api/auth/callback/github`.
- **GitHub App** (the review bot): step 3.

### 3. Expose the webhook and create the GitHub App

GitHub can't reach `localhost`, so open a tunnel to the API server (port 5001):

```sh
npx smee-client --url https://smee.io/<your-channel> --target http://localhost:5001/api/webhooks/github
# or: ngrok http 5001   → webhook URL https://<id>.ngrok-free.app/api/webhooks/github
```

Create the app at https://github.com/settings/apps/new:

- **Webhook URL:** the smee channel URL, or the ngrok URL above. **Webhook secret:** `GITHUB_BOT_WEBHOOK_SECRET`.
- **Repository permissions:** Pull requests (read & write), Issues (read & write), Checks (read & write), Contents (read-only), Metadata (read-only).
- **Subscribe to events:** Pull request, Push (installation events are sent automatically).

Put the App ID, the app's URL slug and the private key (`.pem` contents on one line with `\n`) into `.env`.

### 4. Start everything

```sh
pnpm dev
```

| What | URL |
|---|---|
| Web dashboard | http://localhost:3000 |
| API server | http://localhost:5001/health |
| Streaming (SSE) | http://localhost:5002/health |
| Queue dashboard (dev only) | http://localhost:5001/admin/queues |
| Redis Commander | http://localhost:8081 |

### 5. Try it

1. Open http://localhost:3000 and **sign in with GitHub first** (an installation is linked to your account only after you've signed in).
2. On **Repositories**, click *Add repositories* and install the GitHub App on a test repository. Its default branch is indexed in the background.
3. Open a pull request. Watch it under **Review History**, then see the review on GitHub. Push a fix and watch the thread resolve.

[docs/USAGE.md](docs/USAGE.md) explains what each part of a review means, how to configure a repository and how to troubleshoot.

To replay a webhook without GitHub: `pnpm replay pull_request.opened` signs `fixtures/webhooks/pull_request.opened.json` and posts it to the local server.

## Deploy

The backend ships as Docker images built from one `Dockerfile` (`--build-arg APP=<workspace>`). `docker-compose.prod.yml` runs the API server, both workers, the streaming service, Postgres and Redis, and applies the database schema before the services start:

```sh
cp .env.example .env      # fill in secrets
docker compose -f docker-compose.prod.yml up -d --build
```

Deploy `apps/web` to Vercel (or any Node host) and point `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_STREAMING_URL` at the server (5001) and streaming service (5002). Set the GitHub App's webhook URL to `https://<server>/api/webhooks/github`.

## Project structure

```
apps/
  server/               Express: webhooks (modules/webhook), dashboard API (modules/review, modules/github)
  web/                  Next.js 16 dashboard
services/
  review-worker/        diff/ (parse, render, filter) · review/ (validate, scope, lifecycle, config)
                        publish/ (GitHub API, comment formatting) · pipeline/ (run-review state machine)
  repo-indexer/         sync/ (tree diff, chunking, embeddings, Pinecone)
  streaming-service/    SSE relay
packages/               db · queue · redis · ai · logger · types
fixtures/               webhook payloads and diffs for tests and replay
docs/                   REDESIGN_PLAN.md (design notes and decision log), architecture diagram
```

`docs/REDESIGN_PLAN.md` records how the pipeline was rebuilt, phase by phase, with the reasoning behind each decision and every deviation from the original plan.

## Roadmap

- Chat: answer follow-up questions in review threads
- Suggested fixes as GitHub suggestion blocks that can be applied with one click
- Per-repository settings in the dashboard (today: `.reviewpilot.yml`)
- Pluggable model providers (the review interface is provider-agnostic; only Gemini is wired up)

## Credits and license

ReviewPilot is based on **Open Review** by Mihir, licensed under the GNU AGPL-3.0, and modified by Ishwarsingh Girase in 2026: the review pipeline, reliability layer, incremental reviews, indexing and live dashboard were redesigned and rebuilt (see `docs/REDESIGN_PLAN.md`). This project stays under the same license (see [`LICENSE`](LICENSE)). If you run a modified version as a public service, you must make its source code available.
