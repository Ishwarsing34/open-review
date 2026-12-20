---
paths:
  - "packages/db/**"
---

# Database (`@repo/db`, Prisma 7)

- Prisma 7 with the `@prisma/adapter-pg` driver adapter. Default export is the singleton (`import prisma from '@repo/db'`); `Prisma` (types/namespace) is a named export.
- The client is generated into `packages/db/src/generated/prisma` (gitignored). Run `pnpm --filter @repo/db db:generate` (or `pnpm build`) before running anything that imports `@repo/db`. `db` points `main` at `src/index.ts`.
- Schema `prisma/schema.prisma`: better-auth tables plus Installation, Repository, RepositoryBranch, RepoIndexingJob, IndexingEvent, IndexedFile, FileChunk, Review, ReviewRun, ReviewComment, ReviewEvent, WebhookDelivery.
- The relation from `Review` to `Repository` is (historically) named `user`: `review.user` is the repository, and `review.user.userId` the owner.
- Dev workflow is `db:push`; `db:migrate` for real migrations. The config falls back to `postgresql://postgres:postgres@localhost:5444/postgres` when `DIRECT_URL`/`DATABASE_URL` are unset.
