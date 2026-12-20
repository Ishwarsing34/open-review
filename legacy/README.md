# Retired code

Kept outside the pnpm workspace for reference while the redesign (`docs/REDESIGN_PLAN.md`) settles. Delete this
folder once the new pipeline has been verified on a real repository.

- `repo-indexer-lib/`: the old `services/repo-indexer/src/lib` (recursive Contents API crawl, per-chunk embeddings,
  chunk text in Pinecone metadata). Replaced by `services/repo-indexer/src/sync/` in Phase 4.
- `pr-processor/`, `ai-review-worker/` (move them here with `pnpm dev` stopped): replaced by `services/review-worker`.
