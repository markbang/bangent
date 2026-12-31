# syntax=docker/dockerfile:1
# Build from the repository root with --target server, agent or sandbox.

FROM oven/bun:1.5.0-slim AS manifests
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/web/package.json apps/web/
COPY packages/ui/package.json packages/ui/
COPY packages/protocol/package.json packages/protocol/
COPY packages/sdk/package.json packages/sdk/
COPY packages/server/package.json packages/server/
COPY packages/sandbox/package.json packages/sandbox/
COPY packages/pi-extension-bangent/package.json packages/pi-extension-bangent/
COPY packages/agent/package.json packages/agent/
COPY packages/internal/package.json packages/internal/
COPY packages/node/package.json packages/node/
COPY packages/relay/package.json packages/relay/

FROM manifests AS build
RUN --mount=type=cache,id=bangent-bun,target=/var/cache/bun BUN_INSTALL_CACHE_DIR=/var/cache/bun bun install --frozen-lockfile
COPY packages/protocol/src packages/protocol/src
COPY packages/sdk/src packages/sdk/src
COPY packages/ui/src packages/ui/src
COPY apps/web/tsconfig.json apps/web/vite.config.ts apps/web/
COPY apps/web/public apps/web/public
COPY apps/web/src apps/web/src
RUN bun run build

FROM manifests AS prod-deps
RUN --mount=type=cache,id=bangent-bun,target=/var/cache/bun BUN_INSTALL_CACHE_DIR=/var/cache/bun bun install --frozen-lockfile --production

FROM node:24.22.3-trixie-slim AS node

# Shared runtime: Bun, Node with npm, and the tools Pi's own tools shell out to (ripgrep and fd for grep and find, git
# for its undo, ssh for remotes, curl and ca-certificates for the network), procps and less (ADR 0018). The base image's `node`
# is a fallback symlink to bun; remove it so only real Node answers.
FROM oven/bun:1.5.0-slim AS runtime
COPY LICENSE /usr/share/doc/bangent/LICENSE
RUN rm -rf /usr/local/bun-node-fallback-bin
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx
RUN apt-get update \
  && apt-get install -y --no-install-recommends bash ca-certificates curl fd-find git less openssh-client procps ripgrep \
  && rm -rf /var/lib/apt/lists/*
ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    NODE_ENV=production \
    BANGENT_WORKSPACE_ROOT=/workspace
WORKDIR /app
RUN node --version && npm --version && bun --version && git --version

# The sandbox: where Pi's tools act (ADR 0019), a machine that keeps its state (ADR 0020). The agent has root here (ADR 0017) and
# installs what it needs; compose keeps /usr, /etc, /var, /opt, /home and /root on volumes, which Docker fills from this image
# the first time, so packages, tools and logins survive every deploy. Only /app comes from the image each time: the execution
# service, its own Bun and tini, so a new image updates the service without touching the machine, and the agent upgrading or
# removing Bun in /usr does not change what runs the service (it still links the system's libc). It sees the projects in /workspace, never /data or the platform's keys.
FROM runtime AS sandbox
RUN apt-get update && apt-get install -y --no-install-recommends sudo tini && rm -rf /var/lib/apt/lists/*
# Docker's own init (`init: true`) is mounted at /sbin, inside the /usr volume, where it would be hidden: tini reaps here instead.
RUN mkdir -p /app/bin && cp /usr/local/bin/bun /app/bin/bun && cp /usr/bin/tini-static /app/bin/tini
ENV HOME=/home/agent \
    BANGENT_SANDBOX_PORT=49123 \
    PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright
RUN mkdir -p /workspace /home/agent /opt/ms-playwright && chown -R bun:bun /workspace /home/agent /opt/ms-playwright
COPY --chmod=0440 deploy/sudoers /etc/sudoers.d/bun
COPY --from=prod-deps /app/node_modules node_modules
COPY --from=prod-deps /app/packages/sandbox/node_modules packages/sandbox/node_modules
COPY package.json bun.lock ./
COPY packages/protocol/package.json packages/protocol/
COPY packages/sandbox/package.json packages/sandbox/
COPY packages/protocol/src packages/protocol/src
COPY packages/sandbox/src packages/sandbox/src
COPY --chmod=0755 scripts/browser-env.sh scripts/
USER bun
WORKDIR /workspace
EXPOSE 49123
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --start-interval=2s --retries=3 \
  CMD ["/app/bin/bun", "-e", "fetch(`http://127.0.0.1:${process.env.BANGENT_SANDBOX_PORT ?? 49123}/health`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["/app/bin/tini", "--", "/app/bin/bun", "/app/packages/sandbox/src/serve.ts"]

FROM runtime AS backend
ENV PORT=3000 \
    HOME=/data/home \
    BANGENT_DB=/data/bangent.sqlite \
    BANGENT_ATTACHMENTS_ROOT=/data/attachments
RUN mkdir -p /workspace /data/attachments /data/home && chown -R bun:bun /data /workspace
COPY --from=prod-deps /app/node_modules node_modules
COPY --from=prod-deps /app/packages/internal/node_modules packages/internal/node_modules
COPY --from=prod-deps /app/packages/sandbox/node_modules packages/sandbox/node_modules
COPY packages/sandbox/package.json packages/sandbox/
COPY package.json bun.lock ./
COPY packages/internal/package.json packages/internal/
COPY packages/protocol/package.json packages/protocol/
COPY packages/internal/src packages/internal/src
COPY packages/protocol/src packages/protocol/src
COPY packages/sandbox/src packages/sandbox/src

FROM backend AS agent
COPY --link --from=prod-deps /app/packages/agent/node_modules packages/agent/node_modules
COPY --link --from=prod-deps /app/packages/sdk/node_modules packages/sdk/node_modules
COPY --link --from=prod-deps /app/packages/pi-extension-bangent/node_modules packages/pi-extension-bangent/node_modules
COPY packages/sdk/package.json packages/sdk/
COPY packages/sdk/src packages/sdk/src
COPY packages/pi-extension-bangent/package.json packages/pi-extension-bangent/
COPY packages/pi-extension-bangent/src packages/pi-extension-bangent/src
COPY packages/agent/package.json packages/agent/
COPY packages/agent/src packages/agent/src
ENV BANGENT_AGENT_PORT=3002
USER bun
EXPOSE 3002
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --start-interval=2s --retries=3 \
  CMD ["bun", "-e", "fetch(`http://127.0.0.1:${process.env.BANGENT_AGENT_PORT ?? 3002}/health`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["sh", "-c", "mkdir -p \"$HOME\" && exec bun /app/packages/agent/src/serve.ts"]

FROM backend AS server
COPY --link --from=prod-deps /app/apps/web/node_modules apps/web/node_modules
COPY --link --from=prod-deps /app/packages/ui/node_modules packages/ui/node_modules
COPY --link --from=prod-deps /app/packages/server/node_modules packages/server/node_modules
COPY packages/ui/package.json packages/ui/
COPY packages/server/package.json packages/server/
COPY packages/server/src packages/server/src
COPY apps/web/package.json apps/web/server.ts apps/web/static.ts apps/web/
COPY scripts/healthcheck.ts scripts/
COPY --link --from=build /app/apps/web/dist apps/web/dist
USER bun
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --start-interval=2s --retries=3 CMD ["bun", "/app/scripts/healthcheck.ts"]
ENTRYPOINT ["sh", "-c", "mkdir -p \"$HOME\" && exec bun /app/apps/web/server.ts"]
