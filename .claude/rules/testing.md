---
paths:
  - "**/*.test.ts"
  - "fixtures/**"
  - "vitest.config.ts"
---

# Testing

- Vitest runs from the root only (`pnpm test`, config `vitest.config.ts`: `{apps,services,packages}/*/src/**/*.test.ts`, `apps/web` excluded). Workspaces have no `test` script. Run a subset with `pnpm test <path>`.
- Integration tests (`*.integration.test.ts`, plus the Redis rate-limiter test) use the real dev Postgres and Redis (`pnpm infra`) and skip themselves when they are down. They create their own `it-user-*` user and delete it (cascade) afterwards; keep that pattern.
- GitHub, the LLM and Pinecone are always faked (fake octokit in `run-review.integration.test.ts`, mocked `@repo/ai`, fake `VectorStore`).
- CI (`.github/workflows/ci.yml`) runs the same suite with Postgres on 5444 and Redis on 6379 as service containers, after `prisma db push`.
- Fixtures: `fixtures/webhooks/*.json` (signed and replayed by `pnpm replay <name>`) and `fixtures/diffs/`.
