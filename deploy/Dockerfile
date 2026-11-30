# syntax=docker/dockerfile:1
# Build from the repository root: docker build -f deploy/Dockerfile -t bangent .

FROM oven/bun:1.4.5-slim AS build
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/web/package.json apps/web/
COPY packages/ui/package.json packages/ui/
COPY packages/protocol/package.json packages/protocol/
COPY packages/sdk/package.json packages/sdk/
COPY packages/server/package.json packages/server/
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
RUN bun install --frozen-lockfile --production

FROM node:24.22.3-trixie-slim AS node

FROM oven/bun:1.4.5-slim
# Pi runs in the server, on Bun. Node and npm are for what Pi starts: Pi packages (`pi install npm:…`), MCP servers through
# npx, a project's scripts. The base image's `node` is a fallback symlink to bun; remove it so only real Node answers.
RUN rm -rf /usr/local/bun-node-fallback-bin
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx
# The image is the runtime, not an inventory of every tool a session might want (ADR 0018): what is here is what the product
# cannot run without — the tools Pi's own tools shell out to (ripgrep and fd for grep and find, git for its undo, ssh for
# remotes, curl and ca-certificates for the network), procps and less for the commands a session runs, and sudo, which the agent
# uses to install everything else (ADR 0017). `scripts/browser-env.sh` adds the browser environment when a session needs one.
RUN apt-get update \
  && apt-get install -y --no-install-recommends bash ca-certificates curl fd-find git less openssh-client procps ripgrep sudo \
  && rm -rf /var/lib/apt/lists/*
# The agent has root in the container: the container is the boundary (ADR 0013), and the agent installs what it needs (ADR 0017).
# The server process itself stays `bun`, so the files Pi writes are its own; `visudo -c` parses the file.
COPY --chmod=0440 deploy/sudoers /etc/sudoers.d/bun
# The platform project (/workspace/platform) is Pi's configuration and holds its sessions; HOME on /data keeps git, ssh and tool logins across upgrades.
ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    NODE_ENV=production \
    PORT=3000 \
    HOME=/data/home \
    BANGENT_DB=/data/bangent.sqlite \
    BANGENT_WORKSPACE_ROOT=/workspace \
    BANGENT_ATTACHMENTS_ROOT=/data/attachments \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
WORKDIR /app
COPY --from=prod-deps /app/node_modules node_modules
COPY --from=prod-deps /app/apps/web/node_modules apps/web/node_modules
COPY --from=prod-deps /app/packages/ui/node_modules packages/ui/node_modules
COPY --from=prod-deps /app/packages/server/node_modules packages/server/node_modules
COPY package.json bun.lock ./
COPY packages/ui/package.json packages/ui/
COPY packages/protocol/package.json packages/protocol/
COPY packages/protocol/src packages/protocol/src
COPY packages/server/package.json packages/server/
COPY packages/server/src packages/server/src
COPY apps/web/package.json apps/web/server.ts apps/web/static.ts apps/web/
COPY scripts/healthcheck.ts scripts/
COPY --chmod=0755 scripts/browser-env.sh scripts/
COPY --from=build /app/apps/web/dist apps/web/dist
# Where a browser goes when a session installs one: `bun` owns it, so `scripts/browser-env.sh` needs sudo for the packages only,
# and a Playwright upgrade lands beside the old revision.
RUN mkdir -p /workspace /data/attachments /data/home /ms-playwright \
  && chown -R bun:bun /data /workspace /ms-playwright \
  && node --version && npm --version && bun --version && git --version
USER bun
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --start-interval=2s --retries=3 CMD ["bun", "/app/scripts/healthcheck.ts"]
ENTRYPOINT ["sh", "-c", "mkdir -p \"$HOME\" && exec bun /app/apps/web/server.ts"]
