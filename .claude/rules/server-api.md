---
paths:
  - "apps/server/**"
---

# API server and webhooks (`apps/server`, Express, :5001)

## Webhooks (`src/modules/webhook/`)

- `route.ts` is mounted **before** `cors`/`express.json()` and reads the raw body: the HMAC (`GITHUB_BOT_WEBHOOK_SECRET`) is verified over the exact bytes (`signature.ts`). Without the secret every webhook is rejected (fail closed).
- Deliveries are deduped by `X-GitHub-Delivery` in `WebhookDelivery` (duplicate → 200 "duplicate"); on handler error the row is deleted so GitHub's redelivery is processed.
- `handlers/`: `pull-request.ts` (queues reviews; drafts skipped unless `REVIEW_DRAFTS=true`), `push.ts` (default branch only → indexing), `installation.ts` (repo sync; queues `purge` before deleting repos), `indexing.ts` (`queueIndexing`, `queuePurge`, `ensureDefaultBranch`).
- Replay a fixture locally: `pnpm replay pull_request.opened`.

## REST API for the dashboard

- All routes check `Authorization: Bearer <session>` via `src/middleware/auth.ts` (better-auth with the bearer plugin, same DB and `BETTER_AUTH_SECRET` as the web app).
- `src/modules/review/service.ts`: cursor-paginated history (`?cursor&limit&repo&status`, list fields only), stats via SQL aggregates (`groupBy`/`count`), detail with runs and comment states, events ordered by `seq`. Return explicit shapes: `Review.summaryCommentId`, `ReviewRun.checkRunId` and `ReviewComment.githubCommentId` are `BigInt`, which `JSON.stringify` cannot serialize; never spread raw rows into responses.
- `POST /api/stream-ticket { reviewId }`: ownership check, then a 60-second ticket for the streaming service.
- `src/modules/github/service.ts`: connected repositories with the default branch's indexing status; `POST /api/github/repos/:id/reindex` (409 while a recent job is pending/processing).
- Responses use `SuccessResponse` / `FailResponse` builders (`src/utils/response-helpers.ts`): `{ success, message, content }`.
- Dev-only Bull Board at `/admin/queues`.

## Deployment

One root `Dockerfile` builds any backend workspace (`--build-arg APP=<package name> --build-arg APP_DIR=<folder>`): it installs only that workspace's dependency graph, builds its dependencies, and runs `tsx src/index.ts` (`@repo/ai` and `@repo/db` are consumed as TypeScript source). `docker-compose.prod.yml` adds Postgres, Redis and a one-shot `migrate` service (`prisma db push`) that the apps wait for. `.dockerignore` excludes `apps/web`, retired services, env files and generated code.
