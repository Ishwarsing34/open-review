# syntax=docker/dockerfile:1.7
#
# One image recipe for every backend process. Pick the workspace with --build-arg APP=<package name>:
#   docker build --build-arg APP=server -t reviewpilot-server .
#   (APP = server | review-worker | repo-indexer | @repo/streaming-service)
# APP_DIR is the workspace folder (apps/server, services/review-worker, ...), used as the working directory.
#
# @repo/ai and @repo/db are consumed as TypeScript source, so processes run under tsx rather than plain node.

ARG NODE_VERSION=24-alpine

FROM node:${NODE_VERSION} AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable
WORKDIR /app

# ---- install: only the selected workspace and its dependencies ----------------------------------------
FROM base AS build
ARG APP
RUN test -n "$APP" || (echo "Pass --build-arg APP=<workspace package name>" && exit 1)
COPY . .
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter "${APP}..."
# Build the workspace's dependencies (dist/ of @repo/queue, redis, logger, types; prisma generate for @repo/db).
RUN pnpm --filter "${APP}^..." run --if-present build \
    && pnpm --filter "${APP}" run --if-present build

# ---- runtime --------------------------------------------------------------------------------------------
FROM base AS runtime
ARG APP_DIR
ENV NODE_ENV=production APP_DIR=${APP_DIR}
COPY --from=build --chown=node:node /app /app
USER node
WORKDIR /app/${APP_DIR}
CMD ["sh", "-c", "exec node_modules/.bin/tsx src/index.ts"]
