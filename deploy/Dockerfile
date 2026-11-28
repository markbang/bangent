# syntax=docker/dockerfile:1
# Build from the repository root: docker build -f deploy/Dockerfile -t bangent .

FROM oven/bun:1.4.5-slim AS build
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/web/package.json apps/web/
COPY packages/ui/package.json packages/ui/
RUN bun install --frozen-lockfile
COPY apps/web apps/web
COPY packages/ui packages/ui
RUN bun run build

FROM oven/bun:1.4.5-slim AS prod-deps
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/web/package.json apps/web/
COPY packages/ui/package.json packages/ui/
RUN bun install --frozen-lockfile --production

FROM node:24.22.3-trixie-slim AS node

FROM oven/bun:1.4.5-slim
# Pi runs on Node. The base image's `node` is a fallback symlink to bun; remove it so only real Node answers.
RUN rm -rf /usr/local/bun-node-fallback-bin
COPY --from=node /usr/local/bin/node /usr/local/bin/node
ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    NODE_ENV=production \
    PORT=3000 \
    BANGENT_DB=/data/bangent.sqlite \
    BANGENT_WORKSPACE_ROOT=/data/workspaces \
    BANGENT_ATTACHMENTS_ROOT=/data/attachments \
    BANGENT_FILES_ROOT=/data/workspaces
WORKDIR /app
COPY --from=prod-deps /app/node_modules node_modules
COPY --from=prod-deps /app/apps/web/node_modules apps/web/node_modules
COPY --from=prod-deps /app/packages/ui/node_modules packages/ui/node_modules
COPY package.json bun.lock ./
COPY packages/ui/package.json packages/ui/
COPY apps/web/package.json apps/web/server.ts apps/web/
COPY apps/web/server apps/web/server
COPY scripts/healthcheck.ts scripts/
COPY --from=build /app/apps/web/dist apps/web/dist
RUN mkdir -p /data/workspaces /data/attachments && chown -R bun:bun /data && node --version && bun --version
USER bun
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --start-interval=2s --retries=3 CMD ["bun", "/app/scripts/healthcheck.ts"]
ENTRYPOINT ["bun", "/app/apps/web/server.ts"]
