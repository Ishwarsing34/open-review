# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

ReviewPilot: a GitHub App bot that reviews pull requests with AI (Gemini via the Vercel `ai` SDK), similar to CodeRabbit. Forked from "Open Review"; keep the AGPL credit in the README. It's a pnpm + Turborepo monorepo. Everything is TypeScript ESM (`"type": "module"`), so relative imports in Node packages use `.js` extensions.

Feature-specific guidance lives in `.claude/rules/` and loads when you work on matching files:

| Rule | Covers |
|---|---|
| `review-pipeline.md` | review-worker state machine, retries, line validation, comment lifecycle, `@repo/ai` |
| `indexing.md` | repo-indexer sync, Pinecone layout, embedding rate limits, review-time context |
| `queues-and-events.md` | `@repo/queue`, progress events, streaming service, stream tickets, the SSE hook |
| `server-api.md` | webhooks and the dashboard REST API in `apps/server` |
| `web-dashboard.md` | `apps/web` (Next.js 16) |
| `database.md` | `@repo/db`, Prisma schema and client generation |
| `testing.md` | Vitest setup, integration tests, fixtures |

## Commands

```sh
pnpm install
pnpm infra                         # docker compose: Redis :6379, redis-commander :8081, Postgres :5444
pnpm dev                           # turbo dev for everything (builds ^deps first)
pnpm dev --filter=web              # one workspace (names: web, server, review-worker, repo-indexer,
                                   #   @repo/streaming-service, @repo/db, ...)
pnpm build                         # turbo build
pnpm test                          # vitest from the root; integration tests need pnpm infra
pnpm replay pull_request.opened    # sign fixtures/webhooks/<name>.json and POST it to localhost:5001

# Production images (one Dockerfile, pick the workspace) and the full backend stack
docker build --build-arg APP=review-worker --build-arg APP_DIR=services/review-worker .
docker compose -f docker-compose.prod.yml up -d --build

# Database (packages/db)
pnpm --filter @repo/db db:generate # prisma generate (gitignored output; needed before anything imports @repo/db)
pnpm --filter @repo/db db:push
pnpm --filter @repo/db db:migrate

# Lint/format: Biome at the root (4 spaces, single quotes, semicolons, 120 cols)
pnpm exec biome check .            # add --write to fix; CI runs `biome ci .` and must stay error-free
pnpm --filter web lint             # apps/web also has its own ESLint (next config)
```

## Architecture

**A redesign is in progress in `docs/REDESIGN_PLAN.md`** (its "Progress" section says which phases are done). Read it before changing the review pipeline. Diagrams: the Mermaid charts in `README.md` and `docs/architecture.excalidraw`; update both when you add a service or queue. CI (`.github/workflows/ci.yml`) runs Biome, the build, the web type check and lint, the tests (with Postgres and Redis services) and the Docker builds.

Separate processes connected by **BullMQ queues on Redis**:

| Process | Role | Consumes | Produces |
|---|---|---|---|
| `apps/server` (Express, :5001) | GitHub webhook receiver + REST API for the dashboard. Dev-only Bull Board at `/admin/queues` | — | `review`, `repo-index` |
| `services/review-worker` | Runs a review end to end and publishes it to GitHub; stuck-run sweeper | `review`, `review-sweeper` | — |
| `services/repo-indexer` | Syncs the default branch into Pinecone; purges removed repos | `repo-index` | — |
| `services/streaming-service` (:5002) | SSE relay of Redis pub/sub `review-events:<reviewId>`; never writes to the DB | pub/sub | — |
| `apps/web` (Next.js 16, :3000) | Dashboard, review history, repo management | — | — |

PR flow: webhook → `Review` + one `ReviewRun` per head SHA → `review` job → `queued → fetching → analyzing → publishing → completed` (or `failed` / `superseded`) → one GitHub review, a sticky summary and a check run. Progress events go to the DB, then pub/sub, then the browser.

**Shared packages** (`@repo/*`, `workspace:*`): `db` (Prisma), `queue` (queue names, job types, retry classification, BullMQ wrappers, event publisher, stream tickets), `redis` (client, pub/sub, rate limiter), `ai` (review, summaries, embeddings), `logger` (pino), `types`. `db` and `ai` point `main` at `src/index.ts`; `queue`, `redis`, `logger` and `types` point at `dist/` and must be built after changes (turbo `dev` does this through `^build`).

## Conventions

- Don't write queue names as string literals; import them from `@repo/queue`.
- **Auth:** better-auth with GitHub OAuth, owned by the web app. `apps/server` and `streaming-service` check `Authorization: Bearer <token>` sessions against the same DB, so `BETTER_AUTH_SECRET` must match everywhere (it also signs stream tickets).
- **Environment:** the root `.env` is the single source of truth; `scripts/sync-env.mjs` (run by `predev` or `pnpm env:sync`) copies it into every app and service. Edit the root file, not the copies. Redis: `REDIS_URL` (`redis://` plain, `rediss://` TLS with verified certificates) or `REDIS_HOST`/`REDIS_PORT`, resolved in one place (`redisConnectionOptions()` in `@repo/redis`); locally leave both unset. All `.env*` files are gitignored. `.env.example` documents every variable. Variables: `DATABASE_URL`, `DIRECT_URL`, `REDIS_URL`, `PINECONE_SECRET_KEY`, `PINECONE_INDEX`, `GOOGLE_GENERATIVE_AI_API_KEY`, `GITHUB_APP_ID`, `GITHUB_BOT_PRIVATE_KEY`, `GITHUB_BOT_WEBHOOK_SECRET`, `GITHUB_CLIENT_ID`/`GITHUB_CLIENT_SECRET`, `BETTER_AUTH_SECRET`, `ALLOWED_ORIGINS`, `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_STREAMING_URL`, `NEXT_PUBLIC_APP_URL`; tuning variables are listed in the rules. README "Run locally" has the GitHub App and OAuth setup.
