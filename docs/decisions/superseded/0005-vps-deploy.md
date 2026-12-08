# 0005 — One image and one compose file for a Linux VPS

Date: 2026-11-28
Status: historical. See [the current deployment template](../../../deploy/docker-compose.yml) for the three published images and proxy-independent networking; 0013 and 0022 supersede the process layout below.

## Context

The owner's VPS is amd64 Linux with root and Docker, already runs Traefik v3 on 80/443 behind Cloudflare, and has no `/dev/kvm`. bangent needs to run there as packaging only: same server, same routes, same `local` executor (`0001-stack.md`, local-first amendment), no new storage layer.

## Decision

- **Images.** Three stages from `deploy/Dockerfile`, built from the repository root. `build` and `prod-deps` are `oven/bun:1.4.5-slim`; the final stage is `oven/bun:1.4.5-slim` plus the `node` binary copied from `node:24.22.3-trixie-slim`. Both bases are Debian trixie (registry config of the amd64 manifests, `oven/bun:1.4.5-slim` `sha256:75cb48d6…`, `node:24.22.3-trixie-slim` `sha256:6709bf85…`), so Node runs against the glibc it was built for. Bun 1.4.5 matches `@types/bun`; Node 24.22.3 is the version the Pi host was developed against. Pins are tags; a tag that moves needs a rebuild to pick it up.
- **Why Node.** The server runs on Bun, but `server/pi/host.ts` starts Pi as `node <pi>/dist/bundle/cli.js`. The bun image ships `/usr/local/bun-node-fallback-bin/node`, a symlink to bun; the final stage removes it and drops it from `PATH`, so `node` is only real Node.
- **Pi is a runtime dependency.** `@earendil-works/pi-coding-agent` moves from root `devDependencies` to `dependencies` (`bun.lock` updated), so `bun install --production` installs it. Its resolution from `apps/web/server/pi` is unchanged.
- **Final image contents.** `/app/{package.json,bun.lock}`, `packages/ui/package.json`, `apps/web/{package.json,server.ts,server/,dist/}`, `scripts/healthcheck.ts`, and the production `node_modules` of the root, `apps/web` and `packages/ui`. No tests, e2e, Vite config, dev entry, docs, `.env` or `.git`; `.dockerignore` keeps them out of the context and the final stage copies by name. `vite` is still in `node_modules`: `@tanstack/react-start` depends on it at runtime through `@tanstack/start-plugin-core`; none of the repository's own devDependencies are installed. `/app` belongs to root; the server runs as `bun` (uid 1000) and writes only `/data`.
- **State.** One named volume at `/data`: `BANGENT_DB=/data/bangent.sqlite` (Pi's runtime under `/data/rt` and its state under `/data/pi` follow the database directory), `BANGENT_WORKSPACE_ROOT=/data/workspaces`, `BANGENT_ATTACHMENTS_ROOT=/data/attachments`, and `BANGENT_FILES_ROOT=/data/workspaces` so `/api/files` lists workspaces rather than the server's own sources. The image holds no `.git`, so the "workspace root may not be inside the repository" check has nothing to refuse; it still runs.
- **One port.** The server listens on `PORT` (default 3000). Compose publishes it on `127.0.0.1` only. Traefik reaches the container over its external Docker network. The app has no login, so the port is never on a public interface.
- **Traefik.** Docker labels on a shared external network, not a file provider: the router follows the container, and nothing needs the host's bridge address. `BANGENT_HOST`, `TRAEFIK_NETWORK`, `TRAEFIK_ENTRYPOINT` (default `websecure`) and `TRAEFIK_CERTRESOLVER` (empty: Traefik's default certificate, e.g. a Cloudflare origin certificate) come from `deploy/.env`; compose refuses to start without the first two and names them.
- **Proxy headers.** `server/forwarded.ts` rewrites the request URL from the first value of `X-Forwarded-Proto`, `X-Forwarded-Host` and `X-Forwarded-Port`; malformed values are ignored. The headers are trusted because only Traefik and the host's loopback reach the port. SSE responses carry `Cache-Control: no-cache, no-transform` and `X-Accel-Buffering: no`, set after Hono's `streamSSE` (which writes its own `no-cache`). The server compresses nothing.
- **Health.** (Amended by 0007: the probe reads the public `GET /api/health`, which answers `{ ok }` from the same verdict. Amended by 0008: only a Pi that cannot start at all is unhealthy; no model is `needs-setup`. The table below is the 0006 verdict.) `HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --start-interval=2s --retries=3 CMD ["bun", "/app/scripts/healthcheck.ts"]`, which reads `GET http://127.0.0.1:$PORT/api/config` and decides from the existing body:

  | `/api/config` | Exit | Output |
  |---|---|---|
  | `provider: fake` | 0 | `healthy: provider fake` |
  | `provider: pi`, `credential` set (or `credentialSource: settings`) | 0 | `healthy: provider pi, credential from ANTHROPIC_OAUTH_TOKEN` (or `from settings`; plus `; last error: …` after a failed run) |
  | `provider: pi`, `configured: false` (no credential anywhere) | 0 | `needs-setup: provider pi has no credential: no Anthropic credential is configured: set ANTHROPIC_API_KEY, …` (the server's reason) |
  | `provider: pi`, a credential but an unusable setting (invalid `BANGENT_PI_MODEL`, unusable `BANGENT_PI_AGENT_DIR`) | 1 | `unhealthy: provider pi is unavailable: …` (the server's reason) |
  | no answer, or not 200 | 1 | `unhealthy: GET http://127.0.0.1:3000/api/config failed: …` |

  The output names the credential source, never its value. `--start-interval` needs Docker Engine 25 or later; older engines ignore it and probe every 15 s from the start.

## Consequences

- `docker compose -f deploy/docker-compose.yml up -d --build` from the repository root builds and starts it; `docker build -f deploy/Dockerfile -t bangent:local .` builds the image alone. No KVM, Postgres, Redis or overlayfs. (Amended by 0010: each chat's commands mount an overlay in a user namespace of their own, so the container runs with `seccomp=unconfined` and `apparmor=unconfined`.)
- Traefik routes only to healthy containers. A `pi` with no credential is healthy as `needs-setup` (amended by 0006), so `/settings` stays reachable to enter the first one; its chats answer with the reason until then. A credential with an unusable setting is unhealthy and serves nothing through the proxy; the health output and the startup log name the reason.
- A failed run of a configured Pi (a 401, an overload) stays healthy and is named in the output. Marking it unhealthy would remove the container from Traefik, and only a later run can clear the error. A Pi start failure with a credential set (Node or Pi missing, runtime directory unwritable) is also reported as healthy with the reason; the image ships Node and Pi, so in practice only an unwritable `/data` leads there.
- The container is not isolation. Agent commands run as `bun` in `/data/workspaces` (0010: in `/workspace`, through the chat's layer) with the container's network, as `local` does on a laptop. Whoever reaches the host name can run them, so access control (Cloudflare Access, or a Traefik middleware) belongs in front.
- Pi logins through `BANGENT_PI_AGENT_DIR` work if the directory is on the volume (`/data/pi-agent`); the environment tokens are the documented path.
