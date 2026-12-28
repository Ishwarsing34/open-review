---
paths:
  - "apps/web/**"
---

# Web dashboard (`apps/web`, Next.js 16, :3000)

- Next 16 + React 19 + TanStack Query v5 + Tailwind. Has its own ESLint (`pnpm --filter web lint`) in addition to Biome.
- Auth: better-auth with GitHub OAuth; the web app owns the config (`lib/auth.ts`). Route protection is `proxy.ts` (Next 16's replacement for middleware), which checks the session cookie. API calls send `Authorization: Bearer <session token>`.
- Data layer: `lib/review.ts` (types mirroring `apps/server/src/modules/review/service.ts`, `useReviewHistory` as an infinite query, `useReview`, `reviewKeys`, `isRunActive`) and `lib/github/github-repositories.ts` (connected repos with indexing status, re-index). Keep these types in sync with the server.
- Live progress: `lib/use-review-events.ts` (see the queues-and-events rule). Never put session tokens in URLs; use `fetchStreamTicket`.
- Env: `NEXT_PUBLIC_API_URL` (5001), `NEXT_PUBLIC_STREAMING_URL` (5002), `NEXT_PUBLIC_APP_URL`.
- Theming: light and dark, set by the `dark` class on `<html>` (`lib/theme.ts`; saved choice, else the system). Use the tokens in `app/globals.css` (`bg-card`, `text-muted-foreground`, `text-brand`, `text-link`, …), not `neutral-*` or hex colours; tinted badges need a `dark:` variant.
- Product name in the UI is "ReviewPilot".
