FROM oven/bun:1.5.0-slim AS bun
FROM node:24.22.3-trixie-slim
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
RUN ln -s bun /usr/local/bin/bunx && apt-get update && apt-get install -y --no-install-recommends \
    bash ca-certificates curl file git jq make python3 ripgrep tar unzip \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /workspace
USER node
