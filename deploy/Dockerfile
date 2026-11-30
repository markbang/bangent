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

# The browsers the owner and the tests drive, at the revision `@playwright/test` in `bun.lock` names, so no container downloads
# them at run time and a browser upgrade is a lockfile change.
FROM build AS browsers
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN bunx playwright install chromium && chown -R bun:bun /ms-playwright

FROM oven/bun:1.4.5-slim
# Pi runs in the server, on Bun. Node and npm are for what Pi starts: Pi packages (`pi install npm:…`), MCP servers through
# npx, a project's scripts. The base image's `node` is a fallback symlink to bun; remove it so only real Node answers.
RUN rm -rf /usr/local/bun-node-fallback-bin
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx
# What the environment has, not what one of its uses asks for: what Pi's tools reach for in a project (git, ripgrep and fd for
# grep and find, ssh for remotes, curl), and what a browser needs on this base — `playwright install-deps chromium` for
# Playwright 1.64.1 on Debian trixie, plus libatomic1, which Chromium links and that list omits here; libxau6 and libxdmcp6 come
# in with libxcb1. The browsers themselves come from the `browsers` stage. A missing system library is a change to this file, not
# to a running container: the writable layer is thrown away on the next `up --build` (ADR 0016).
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    bash ca-certificates curl fd-find git less openssh-client procps ripgrep sudo \
    libatomic1 libasound2t64 libatk-bridge2.0-0t64 libatk1.0-0t64 libatspi2.0-0t64 libcairo2 libcups2t64 libdbus-1-3 libdrm2 \
    libgbm1 libglib2.0-0t64 libnspr4 libnss3 libpango-1.0-0 libx11-6 libxcb1 libxcomposite1 libxdamage1 libxext6 libxfixes3 \
    libxkbcommon0 libxrandr2 xvfb libfontconfig1 libfreetype6 xfonts-scalable \
    fonts-noto-color-emoji fonts-unifont fonts-liberation fonts-ipafont-gothic fonts-wqy-zenhei fonts-tlwg-loma-otf fonts-freefont-ttf \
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
COPY --from=build /app/apps/web/dist apps/web/dist
# The browsers are content, not state: they belong in the image, not in the `/data` volume a `down -v` erases. `bun` owns the
# path, so a project that upgrades Playwright installs the newer revision there instead of failing on a read-only directory.
COPY --from=browsers /ms-playwright /ms-playwright
RUN mkdir -p /workspace /data/attachments /data/home && chown -R bun:bun /data /workspace /ms-playwright && node --version && npm --version && bun --version && git --version
USER bun
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --start-interval=2s --retries=3 CMD ["bun", "/app/scripts/healthcheck.ts"]
ENTRYPOINT ["sh", "-c", "mkdir -p \"$HOME\" && exec bun /app/apps/web/server.ts"]
