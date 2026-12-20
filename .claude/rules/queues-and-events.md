---
paths:
  - "packages/queue/**"
  - "packages/redis/**"
  - "services/streaming-service/**"
  - "services/review-worker/src/pipeline/events.ts"
  - "apps/web/lib/use-review-events.ts"
  - "apps/web/app/(root)/review-history/**"
---

# Queues, progress events and live streaming

## Queues (@repo/queue)

- Queue names and payload types come from `@repo/queue` (`QUEUES.review`, `QUEUES.index`, `ReviewJobData`, `IndexJobData`, `reviewJobId`). Never write queue names as string literals.
- `DEFAULT_JOB_OPTIONS`: 5 attempts, exponential backoff. BullMQ forbids `:` in custom job ids (use `-`).
- `createQueue`, `createWorker`, `addJob` wrap BullMQ; `UnrecoverableError` and `DelayedError` are re-exported.
- Every Redis client (ioredis, BullMQ, pub/sub) gets its options from `redisConnectionOptions()` in `packages/redis/src/connection.ts`: `REDIS_URL` (`rediss://` = TLS with certificate checks; `REDIS_TLS_INSECURE=true` to skip them) or `REDIS_HOST`/`REDIS_PORT`/`REDIS_PASSWORD`. Don't build connections elsewhere.
- `queue` and `redis` point `main` at `dist/`: rebuild them (`npx tsc` in the package) after changing them, or let turbo `dev` do it.

## Progress events

- Producers insert a `ReviewEvent` row first (with `runId` and an auto-increment, global `seq`), then publish it on Redis pub/sub `review-events:<reviewId>` (`services/review-worker/src/pipeline/events.ts`, `createEventPublisher()`). The DB is the history; pub/sub is only for live clients.
- `ReviewEventType` in `packages/queue/src/events.ts` lists the stages; `FINAL_REVIEW_EVENTS` are completed/failed/superseded.
- To add a stage: change the type union and `EVENT_LABELS` / status constants in `apps/web/app/(root)/review-history/[id]/_components/constants.ts`.

## Streaming service (:5002)

- Relays pub/sub to browsers over SSE (`/stream/:reviewId`); it does **not** write to the DB. Each message's SSE `id:` is the event's `seq`.
- Auth: browsers pass `?ticket=`, a 60-second HMAC-signed ticket (`createStreamTicket` / `verifyStreamTicket` in `packages/queue/src/stream-ticket.ts`, keyed by `BETTER_AUTH_SECRET`) from `POST /api/stream-ticket { reviewId }` on the API server. A ticket is bound to one review. Non-browser clients may send `Authorization: Bearer <session>`. Session tokens in the query string are rejected.

## Client hook (`apps/web/lib/use-review-events.ts`)

Loads saved events and the live stream in any order and merges them by `seq` (no losses, no duplicates). Each (re)connect refetches saved events to fill gaps. Reconnect backoff 1 s → 30 s; no stream once the run is final (`live: isRunActive(status)`). A final event invalidates the review, history and stats queries.
