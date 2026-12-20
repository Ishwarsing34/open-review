# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

A GitHub App bot that reviews pull requests with AI (Gemini via the Vercel `ai` SDK), similar to CodeRabbit. It's a pnpm + Turborepo monorepo. Everything is TypeScript ESM (`"type": "module"`), so relative imports in Node packages use `.js` extensions.

## Commands

```sh
pnpm install
pnpm infra                         # docker compose: Redis :6379, redis-commander :8081, Postgres :5444
pnpm dev                           # turbo dev for everything (builds ^deps first)
pnpm dev --filter=web              # one workspace (names: web, server, pr-processor, repo-indexer,
                                   #   ai-review-worker, @repo/streaming-service, @repo/db, ...)
pnpm build                         # turbo build

# Database (packages/db)
pnpm --filter @repo/db db:generate # prisma generate -> packages/db/src/generated/prisma (gitignored)
pnpm --filter @repo/db db:push
pnpm --filter @repo/db db:migrate

# Lint/format: Biome at the root (4 spaces, single quotes, semicolons, 120 cols)
pnpm exec biome check .            # add --write to fix
pnpm --filter web lint             # apps/web also has its own ESLint (next config)
```

There are no tests. The `test` scripts in the packages are npm placeholders that exit with an error.

The Prisma client is generated, not committed, and it's gitignored. Run `db:generate` (or `pnpm build`) before running anything that imports `@repo/db`. The Prisma config falls back to `postgresql://postgres:postgres@localhost:5444/postgres` when `DIRECT_URL` or `DATABASE_URL` is unset.

## Architecture

**A redesign is planned in `docs/REDESIGN_PLAN.md`**: read it before changing the review pipeline. It lists known bugs by file and line, the target architecture (one `review-worker` merging pr-processor and ai-review-worker, a `ReviewRun` state machine, optional context) and the phase order. The description below is the *current* architecture.

A visual diagram lives in `docs/architecture.excalidraw` (open it at excalidraw.com or with the VS Code Excalidraw extension). Update it when you add a service or queue.

A queue-driven pipeline: **BullMQ queues on Redis** connect separate processes. Queue names are string constants written out in each file, not shared from one place, so if you rename a queue, change it in every producer and consumer.

| Process | Role | Consumes | Produces |
|---|---|---|---|
| `apps/server` (Express, :5001) | REST API for the web app plus the GitHub webhook receiver (`/api/webhooks`, `modules/webhook/route.ts`) | — | `pr-review`, `repo-index` |
| `services/pr-processor` | Fetches PR details/diff, creates the `Review` row and Check Run, posts GitHub comments | `pr-review`, `pr-comment`, `pr-issues` | `pr-context`, `pr-comment` |
| `services/repo-indexer` | Indexes the repo (chunks + Gemini embeddings into Pinecone index from `PINECONE_INDEX`, default `code-review`). Fetches similar code as PR context | `repo-index`, `pr-context` | `pr-ai-review` |
| `services/ai-review-worker` | Calls `generateCodeReview` and saves the result | `pr-ai-review` | `pr-issues`, `pr-comment` |
| `services/streaming-service` (:5002) | SSE endpoint for live review progress. Writes each event to the `ReviewEvent` table | Redis pub/sub `review-events:<reviewId>` | — |
| `apps/web` (Next.js 16, :3000) | Dashboard, review history, repo management | — | — |

PR flow: webhook → `pr-review` → `pr-context` → `pr-ai-review` → `pr-issues` + `pr-comment` → inline comments and a summary on GitHub. The README has mermaid diagrams of the install, indexing and PR flows, plus details of diff-based indexing (it uses the GitHub Compare API and falls back to a full index on force-push, a first commit or a diff of 500+ files).

**Progress events:** workers publish stage events with `createEventPublisher()` from `@repo/queue` (`packages/queue/src/events.ts`, where `ReviewEventType` lists the stages). The streaming service relays them to browsers over SSE. The web app reads them in `apps/web/lib/use-review-events.ts`. To add a new stage, change the type union and the UI constants in `review-history/[id]/_components/constants.ts`.

**Shared packages** (`@repo/*`, `workspace:*`):
- `db`: Prisma 7 with the `@prisma/adapter-pg` driver adapter. The singleton is the default export (`import prisma from '@repo/db'`). The schema in `prisma/schema.prisma` holds the better-auth tables plus Installation, Repository, RepositoryBranch, RepoIndexingJob, IndexedFile, FileChunk, Review and ReviewEvent.
- `queue`: `createQueue`, `createWorker` and `addJob` wrappers around BullMQ, plus the event publisher. It connects through `REDIS_URL` (TLS) or `REDIS_HOST`/`REDIS_PORT`.
- `redis`: ioredis client and `createPubSub()`.
- `ai`: `generateCodeReview` (`gemini-2.5-flash`, JSON output repaired with `jsonrepair`) and `generateEmbedding` (`gemini-embedding-001`). Edit the review prompt and output schema here.
- `logger` (pino), `types` (GitHub webhook types).
- `kafka` exists but nothing imports it.

`db`, `ai` and `kafka` point `main` at `src/index.ts`. `queue`, `redis`, `logger` and `types` point at `dist/`, so they must be built (turbo `dev` does this through `^build`).

**Auth:** better-auth with GitHub OAuth. Product name in the UI and bot comments is "ReviewPilot" (forked from "Open Review"; keep the AGPL credit in the README). The web app (`apps/web/lib/auth.ts`) owns the auth config. `apps/server` and `streaming-service` each have their own `auth.ts` and check `Authorization: Bearer <token>` sessions against the same DB, so `BETTER_AUTH_SECRET` has to match everywhere. Route protection in the web app lives in `apps/web/proxy.ts` (Next 16's replacement for middleware), which checks for the session cookie.

**GitHub App:** the workers sign in as the app with `GITHUB_APP_ID` and `GITHUB_BOT_PRIVATE_KEY` (literal `\n` sequences are converted to newlines). Webhooks are verified with `GITHUB_BOT_WEBHOOK_SECRET`.

Other environment variables you'll meet: `DATABASE_URL`, `DIRECT_URL`, `REDIS_URL`, `PINECONE_SECRET_KEY`, `PINECONE_INDEX`, `GITHUB_WEBHOOK_SECRET`, `GOOGLE_GENERATIVE_AI_API_KEY` (read by the `@ai-sdk/google` default), `GITHUB_CLIENT_ID`/`GITHUB_CLIENT_SECRET`, `ALLOWED_ORIGINS`, `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_STREAMING_URL`, `NEXT_PUBLIC_APP_URL`. Each app or service loads `.env` from its own folder, so the single source of truth is the root `.env`: `scripts/sync-env.mjs` (run by `predev` or `pnpm env:sync`) copies it into every app and service. Edit the root file, not the copies. Keep `REDIS_URL` unset locally, because `@repo/queue` forces TLS whenever it is set. The Pinecone index must use 1024 dimensions. All `.env*` files are gitignored. README "Run locally" has the GitHub App and OAuth setup.
