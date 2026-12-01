# bangent

Pi on your own server, from your phone.

bangent runs [Pi](https://pi.dev) in a private agent service, through Pi's SDK, put together the way the `pi` CLI puts it together (`docs/decisions/0013-pi-in-the-server.md`): in a project directory, with every built-in tool, extension, skill, prompt template and MCP server on, so a Pi extension works unchanged. Its configuration is the platform's: the `platform` project under the workspace root, never your `~/.pi/agent`. The server holds no state of its own; Pi's session files are the conversations. The web app is a window on that Pi: its replies, tool calls and diffs, `/` commands, `!` commands, model and thinking level, extension dialogs, fork and clone. A run belongs to Pi, not to the page: lock the phone and it keeps going; open the page again and it picks the stream back up.

Compose isolates tool execution in a sandbox container. Local development runs tools on the host unless `BANGENT_SANDBOX_URL` is set. An owner who wants approvals installs an extension that asks; its dialog appears above the composer.

## Status

Pre-alpha. One owner, one server (`docs/decisions/0005-vps-deploy.md`, `docs/decisions/0007-owner-account.md`).

## Stack

| Layer | Choice |
|---|---|
| Agent | [Pi](https://pi.dev) 1.7.0 SDK in `packages/agent`, a separate process, one `AgentSessionRuntime` per session in use |
| Server | Bun + Hono for `/api` and SSE; TanStack Start for SSR |
| Wire | Pi's own RPC records, folded into one view by a reducer the server and the page share (`packages/protocol`) |
| Widgets | Base UI (`@base-ui/react`) |
| Behaviors | UI SDK (`@ui-sdk/core`, `@ui-sdk/react`), only what Base UI does not ship |
| Visual design | [Vercel Geist](https://vercel.com/geist/introduction), applied through [Bangent's StyleX tokens and shared controls](DESIGN.md#page-rules) |
| Data | `bun:sqlite` for accounts and the session index; Pi's session files for conversations |

Deliberate exclusions: Tailwind, Postgres, Redis, multi-tenancy.

## Run it locally

1. Install:

   ```bash
   bun install
   ```

2. Start, with the real agent:

   ```bash
   BANGENT_PROVIDER=pi bun dev
   ```

   Open http://localhost:3000. Until the one account exists, every page goes to `/setup`; the first email and password (at least 8 characters) entered there become the admin account and close registration. Sessions last 12 hours idle and 30 days at most (`BANGENT_SESSION_IDLE_MS`, `BANGENT_SESSION_ABSOLUTE_MS`).

3. Give Pi a model. Pi's agent directory is the `platform` project under the workspace root (by default `~/.local/share/bangent/workspaces/platform`), or `PI_CODING_AGENT_DIR` when you set it (`docs/local-auth.md`). Open `platform` from New chat to edit `models.json` and `settings.json` there: the agent writes a provider's full JSON entry (base URL, API, models, headers, compatibility and the rest of Pi's schema) and its key, the model overrides, and the default model, or you edit the same files yourself. Extensions, skills and prompt templates go in it as they would in `~/.pi/agent`. Pi also reads the agent service's environment, as the CLI reads a shell's. A Claude Pro or Max token from `claude setup-token` is a valid `anthropic` key. `bun run pi:check` sends one `Hi` on that model and reports the model and latency.

Projects are the workspace root and each directory directly in it: `BANGENT_WORKSPACE_ROOT`, by default `~/.local/share/bangent/workspaces` (macOS: `~/Library/Application Support/bangent/workspaces`), never inside this repository. The `platform` project is created there by default and holds Pi's configuration; New chat asks which project when there is more than one. A project with its own `.pi/` or `.agents/skills` is asked about first, with the CLI's trust choices, and the answer is saved in Pi's `trust.json`.

The first log line names what Pi starts on: `bangent provider: pi (anthropic/claude-sonnet-4-5) …`, or why there is none. `bun dev` runs Vite with hot reload and the Bun API on :3001 (`BANGENT_API_PORT`), with `/api` proxied to it, and the private agent on :3002 (`BANGENT_AGENT_PORT`); Ctrl-C stops all three. For local production: `bun run build && bun start` starts the built web/API on `PORT` (default 3000) and its agent. An unwatched, idle session closes after 10 minutes (`BANGENT_PI_IDLE_MS`); an open one takes about 1 MB.

**UI only.** Without `BANGENT_PROVIDER`, the same Pi runs on a local stub model, offline: `bangent provider: fake (fake/fake-1)`. Its tools and extensions are real and work in the project.

**Organize and share chats.** Archive a session from its `…` menu; restore it from **Archived** in the sidebar. **Share session → Create share** makes that same `/s/<id>` link readable without signing in. Visitors see existing and future user and assistant text, not drafts, tool logs, attachments or project files. **Stop sharing** revokes the link. Treat text written into the conversation itself as public while sharing is on.

**Preview a result.** Click an HTML or raster-image path in a reply or under a completed write/edit, or an image returned by a tool. The preview opens beside the conversation on desktop and full-screen on a phone. Refresh rereads the file; **1:1** shows an image at its natural size. HTML previews support static markup, relative stylesheets and local PNG, JPEG, GIF and WebP images, not scripts, external assets or a running dev server. Preview reads require sign-in and stay within the session project; paths outside it, symlinks and files over 10 MiB are not served. Every file in the project opens, Pi's `models.json` and `auth.json` included.

## Deploy

On an amd64 Linux VPS with Docker Engine 25+ and Compose v2, where Traefik v3 already serves 80/443 through its Docker provider, optionally behind Cloudflare. No KVM is needed. Three containers ([ADR 0022](docs/decisions/0022-agent-service.md)): `server` serves the page, authenticates `/api` and forwards streams; `agent` runs Pi, extensions and session recovery; `sandbox` is where Pi's tools and `!` commands act, as `bun` with `sudo`, git, ripgrep, fd, ssh, curl, Node and npm, and reach the network. Sandbox commands have no access to server processes, `/data` or the agent's environment. `/workspace/platform` is the platform project: Pi's `models.json`, `settings.json`, extensions, skills and prompt templates live there, and opening it in New chat lets the agent edit them. It is a project like every other, so commands and `!` run there and can read and write those files: keep keys in `deploy/.env` (ADR 0025). Commands run from the repository root; compose reads `deploy/.env`. Choices and measurements: `docs/decisions/0005-vps-deploy.md`.

The app has one account: the admin, made on the first visit to `/setup`. See `docs/decisions/0007-owner-account.md`.

1. Configure:

   ```bash
   cp deploy/.env.example deploy/.env && chmod 600 deploy/.env
   ```

   Pi's keys are this file's variables, in the agent's environment (`docs/local-auth.md`); Pi gets them as it would a shell's, and the sandbox does not inherit them. A key in `/workspace/platform/models.json` also works, but sandbox commands can read and write that file (ADR 0025). `BANGENT_PROVIDER=fake` runs Pi on a local stub model. Set `BANGENT_AGENT_TOKEN` and `BANGENT_SANDBOX_TOKEN` to **different** secrets (run `openssl rand -hex 32` twice). Server and agent authenticate their link with the first; agent uses the second to reach sandbox. Set `BANGENT_HOST` to the public host name and `TRAEFIK_NETWORK` to the external Docker network Traefik watches (`docker network ls`). `TRAEFIK_ENTRYPOINT` is Traefik's HTTPS entrypoint (default `websecure`). `TRAEFIK_CERTRESOLVER` is its certificate resolver; leave it empty when Traefik's default certificate covers the host, such as a Cloudflare origin certificate.

2. Build and start. **Upgrading the old `bangent` service:** stop it first using the old Compose file (`docker compose -f deploy/docker-compose.yml down`, **without `-v`**), then update the checkout, add `BANGENT_AGENT_TOKEN` to `deploy/.env`, and start the new services. The volume names and schema are unchanged.

   ```bash
   docker compose -f deploy/docker-compose.yml up -d --build
   ```

   Open `https://<BANGENT_HOST>/setup` as soon as the container is up and enter an email and a password; that account is the admin, you are signed in, and registration is closed. Until then, whoever reaches the page first becomes the admin. Sessions made before setup belong to the account afterwards. Then open the `platform` project in New chat and have Pi add your provider and its key to `models.json`, and its model to `settings.json`; the next chat uses them.

   Clone projects into `/workspace`, each in a directory of its own (`docker compose -f deploy/docker-compose.yml exec sandbox git clone … /workspace/<name>`), or ask Pi to in a session at the root. The sandbox keeps its state (ADR 0020): `/usr`, `/etc`, `/var`, `/opt`, `/home` and `/root` are the volumes `bangent_sandbox-*`, so what the agent installs and its git, ssh and tool logins (`HOME` is `/home/agent`) survive every deploy.

   Upgrading from a single container: add `BANGENT_SANDBOX_TOKEN` to `.env`, start once so Docker fills the sandbox's volumes, then copy the agent's old `HOME` into it: `docker run --rm -v bangent_data:/data:ro -v bangent_sandbox-home:/home debian:trixie-slim sh -c 'cp -a /data/home/. /home/agent/ && chown -R 1000:1000 /home/agent'`.

   Restarting only `server` leaves Pi and its stream cursor alive. When `agent` itself restarts, it picks up interrupted sessions from disk instead. A command the agent was running keeps running in the sandbox and its result is read when it ends; any other cut-off tool call is marked interrupted, and Pi continues with a note saying why (ADR 0020). The sandbox is recreated only when its image changes, and that loses the commands running in it then.

   Upgrading from a version with chat layers: back up `/data` first; migration 0008 drops the old transcript copies. Earlier sessions keep their Pi session files and run where they ran; changes never applied from a layer stay under `/data/layers/<session>/upper` and the log says so. An existing `/data/agent` configuration is no longer the default: move its files to `/workspace/platform` or set `PI_CODING_AGENT_DIR=/data/agent`. `BANGENT_PI_MODEL` or `BANGENT_PI_AGENT_DIR` in `.env` stops the start and names what replaces it.

   The container serves the UI and `/api` over plain HTTP on `PORT` (default 3000), published on `127.0.0.1` only. Traefik reaches it over `TRAEFIK_NETWORK` through the labels in `deploy/docker-compose.yml` and terminates TLS. With Cloudflare, use SSL mode Full (strict). Traefik's `X-Forwarded-Proto`, `X-Forwarded-Host` and `X-Forwarded-Port` give the server its public URL. Chat streams are sent with `Cache-Control: no-cache, no-transform` and `X-Accel-Buffering: no`; do not add a compress middleware to this router.

3. Check:

   ```bash
   docker compose -f deploy/docker-compose.yml ps
   docker compose -f deploy/docker-compose.yml exec server bun /app/scripts/healthcheck.ts
   docker compose -f deploy/docker-compose.yml exec agent curl -fsS http://127.0.0.1:3002/health
   docker compose -f deploy/docker-compose.yml exec sandbox sh -c 'curl -fsS "http://127.0.0.1:$BANGENT_SANDBOX_PORT/health"'
   docker compose -f deploy/docker-compose.yml logs -f
   ```

   The public `GET /api/health` checks the server only. If the agent is down, login still works and authenticated chat requests return `503`. The agent has its own private `/health`: no model yet is healthy (set one up in the `platform` project); an unavailable Pi is unhealthy. Signed in, `/api/config` reports the model and any problem with Pi's files. No output shows a key.

4. Keep the data: accounts and the session index and attachments live in the volume `bangent_data` at `/data`, and the sandbox's machine in the `bangent_sandbox-*` volumes; the projects, including the `platform` project (`/workspace/platform`: `models.json` and `settings.json`, and `sessions/` with every conversation), live in the volume `bangent_workspace` at `/workspace`. All survive `down`, `up --build` and host restarts (not `down -v`). Back them up while stopped, and keep the backup as private as the keys:

   ```bash
   docker compose -f deploy/docker-compose.yml stop
   docker run --rm -v bangent_data:/data:ro -v bangent_workspace:/workspace:ro -v bangent_sandbox-home:/home:ro -v "$PWD":/backup debian:trixie-slim tar czf /backup/bangent.tgz /data /workspace /home
   docker compose -f deploy/docker-compose.yml start
   ```

5. The agent has root inside the sandbox (`sudo`, ADR 0017), so a session installs what it needs where it needs it:

   ```bash
   docker compose -f deploy/docker-compose.yml exec sandbox sudo apt-get install -y jq
   ```

   It stays: `/usr`, `/etc`, `/var` and `/opt` are volumes, so it survives `up --build`, like a package on a machine. A sandbox the agent spoiled is reset to the image by removing its machine volumes — `docker compose -f deploy/docker-compose.yml rm -sf sandbox && docker volume rm bangent_sandbox-usr bangent_sandbox-etc bangent_sandbox-var bangent_sandbox-opt bangent_sandbox-root`, then `up -d` — and the server and its sessions are untouched. A new base image reaches only a reset sandbox, so a dependency every new sandbox must have still belongs in `deploy/Dockerfile`.

6. The image is the runtime, not an inventory (ADR 0018), so the browser tests need one command first — in the sandbox, from a checkout in `/workspace`:

   ```bash
   docker compose -f deploy/docker-compose.yml exec sandbox git clone https://github.com/markbang/bangent /workspace/bangent
   docker compose -f deploy/docker-compose.yml exec -w /workspace/bangent sandbox sh -c 'bun install && ./scripts/browser-env.sh && bun run test:e2e'
   ```

   `scripts/browser-env.sh` installs Chromium's libraries and the browser revision `bun.lock` names; it runs twice without effect, and what it installs stays across deploys.

## Layout

```
apps/web           TanStack Start app, and the Bun entry that serves it with the API
packages/server    public API, authentication and streaming proxy; never starts Pi
packages/agent     private API, Pi runtimes and session state; calls sandbox for tool execution
packages/sandbox   tool execution service; acts on the projects as Pi's tools do, with no access to `/data` or the agent's environment
packages/internal  backend-only database migrations and server-agent HTTP helpers
packages/protocol  the API contract: paths, request and answer types, error codes, Pi's records and the reducer over them
packages/sdk       typed client of the API, for every client
packages/ui        Base UI widget wrappers and UI SDK behaviors, StyleX styles
docs               decisions, spikes, notes
```
