# syntax=docker/dockerfile:1
# Build from the repository root: docker build -f deploy/Dockerfile -t bangent . (the server; `--target sandbox` for the sandbox)

FROM oven/bun:1.4.5-slim AS build
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/web/package.json apps/web/
COPY packages/ui/package.json packages/ui/
COPY packages/protocol/package.json packages/protocol/
COPY packages/sdk/package.json packages/sdk/
COPY packages/server/package.json packages/server/
COPY packages/sandbox/package.json packages/sandbox/
COPY packages/pi-extension-bangent/package.json packages/pi-extension-bangent/
RUN bun install --frozen-lockfile
COPY apps/web apps/web
COPY packages packages
RUN bun run build

FROM oven/bun:1.4.5-slim AS prod-deps
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/web/package.json apps/web/
COPY packages/ui/package.json packages/ui/
COPY packages/protocol/package.json packages/protocol/
COPY packages/sdk/package.json packages/sdk/
COPY packages/server/package.json packages/server/
COPY packages/sandbox/package.json packages/sandbox/
COPY packages/pi-extension-bangent/package.json packages/pi-extension-bangent/
RUN bun install --frozen-lockfile --production

FROM node:24.22.3-trixie-slim AS node

# What both containers run on: Bun, Node with npm, and the tools Pi's own tools shell out to (ripgrep and fd for grep and find, git
# for its undo, ssh for remotes, curl and ca-certificates for the network), procps and less (ADR 0018). The base image's `node`
# is a fallback symlink to bun; remove it so only real Node answers.
FROM oven/bun:1.4.5-slim AS runtime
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
COPY --from=prod-deps /app/node_modules node_modules
COPY --from=prod-deps /app/apps/web/node_modules apps/web/node_modules
COPY --from=prod-deps /app/packages/ui/node_modules packages/ui/node_modules
COPY --from=prod-deps /app/packages/server/node_modules packages/server/node_modules
COPY --from=prod-deps /app/packages/sandbox/node_modules packages/sandbox/node_modules
COPY package.json bun.lock ./
COPY packages/ui/package.json packages/ui/
COPY packages/protocol/package.json packages/protocol/
COPY packages/protocol/src packages/protocol/src
COPY packages/sandbox/package.json packages/sandbox/
COPY packages/sandbox/src packages/sandbox/src
RUN node --version && npm --version && bun --version && git --version

# The sandbox: where Pi's tools act (ADR 0019), a machine that keeps its state (ADR 0020). The agent has root here (ADR 0017) and
# installs what it needs; compose keeps /usr, /etc, /var, /opt, /home and /root on volumes, which Docker fills from this image
# the first time, so packages, tools and logins survive every deploy. Only /app comes from the image each time: the execution
# service, its own Bun and tini, so a new image updates the service without touching the machine, and the agent upgrading or
# removing Bun in /usr does not change what runs the service (it still links the system's libc). It sees the projects in /workspace, never /data or the platform's keys.
FROM runtime AS sandbox
RUN apt-get update && apt-get install -y --no-install-recommends sudo tini && rm -rf /var/lib/apt/lists/*
COPY --chmod=0440 deploy/sudoers /etc/sudoers.d/bun
COPY --chmod=0755 scripts/browser-env.sh scripts/
# Docker's own init (`init: true`) is mounted at /sbin, inside the /usr volume, where it would be hidden: tini reaps here instead.
RUN mkdir -p /app/bin && cp /usr/local/bin/bun /app/bin/bun && cp /usr/bin/tini-static /app/bin/tini
ENV HOME=/home/agent \
    BANGENT_SANDBOX_PORT=3001 \
    PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright
RUN mkdir -p /workspace /home/agent /opt/ms-playwright && chown -R bun:bun /workspace /home/agent /opt/ms-playwright
USER bun
WORKDIR /workspace
EXPOSE 3001
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --start-interval=2s --retries=3 \
  CMD ["/app/bin/bun", "-e", "fetch('http://127.0.0.1:3001/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["/app/bin/tini", "--", "/app/bin/bun", "/app/packages/sandbox/src/serve.ts"]

# The server: the page, the API and Pi's thinking. Pi's tools act in the sandbox when BANGENT_SANDBOX_URL names one; nothing the
# agent runs reaches this container. HOME on /data keeps the server's own logins across upgrades.
FROM runtime AS server
ENV PORT=3000 \
    HOME=/data/home \
    BANGENT_DB=/data/bangent.sqlite \
    BANGENT_ATTACHMENTS_ROOT=/data/attachments
COPY packages/server/package.json packages/server/
COPY packages/server/src packages/server/src
COPY packages/sdk/package.json packages/sdk/
COPY packages/sdk/src packages/sdk/src
COPY packages/pi-extension-bangent/package.json packages/pi-extension-bangent/
COPY packages/pi-extension-bangent/src packages/pi-extension-bangent/src
COPY --from=prod-deps /app/packages/sdk/node_modules packages/sdk/node_modules
COPY --from=prod-deps /app/packages/pi-extension-bangent/node_modules packages/pi-extension-bangent/node_modules
COPY apps/web/package.json apps/web/server.ts apps/web/static.ts apps/web/
COPY scripts/healthcheck.ts scripts/
COPY --from=build /app/apps/web/dist apps/web/dist
RUN mkdir -p /workspace /data/attachments /data/home && chown -R bun:bun /data /workspace
USER bun
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --start-interval=2s --retries=3 CMD ["bun", "/app/scripts/healthcheck.ts"]
ENTRYPOINT ["sh", "-c", "mkdir -p \"$HOME\" && exec bun /app/apps/web/server.ts"]
