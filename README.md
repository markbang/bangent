# bangent

A personal agent that runs on your own computer.

One conversation is one workspace: a project directory on your machine. The agent harness (Pi) and its tools run as you, in that directory, with your shell, `PATH` and logins. Destructive commands go through inline approval first. Checkpoints cover the project directory only; nothing outside it is rolled back. There is no isolation in v0: run it only on code you trust. Isolated execution is future work. The web app is a phone-first chat with the tools' output rendered honestly: diffs, terminals, files.

## Status

Pre-alpha. v0 is local-first (`docs/decisions/0001-stack.md`, `docs/design/runtime.md`). Setup spikes are in `docs/spikes.md`.

## Stack

| Layer | Choice |
|---|---|
| Agent | [Pi](https://pi.dev) 1.x, `pi --mode rpc`, a local process in the project directory |
| Execution | `local`: commands run as the user in the project directory; isolated execution is future work |
| Server | Bun + Hono as the outer fetch handler; TanStack Start for SSR |
| Chat UI | AI SDK UI (`ai` 7, `@ai-sdk/react` 4) |
| Widgets | Base UI (`@base-ui/react`) |
| Behaviors | UI SDK (`@ui-sdk/core`, `@ui-sdk/react`), only what Base UI does not ship |
| Styling | StyleX |
| Diffs and files | `@pierre/diffs`, `@pierre/trees` |
| Data | `bun:sqlite` + files on disk |

Deliberate exclusions: Tailwind, Postgres, Redis, multi-tenancy.

## Run it locally

1. Install:

   ```bash
   bun install
   ```

2. Choose the agent's credential. The real agent is Pi on Anthropic; pick one source (`docs/local-auth.md`):

   ```bash
   export BANGENT_PROVIDER=pi

   # Claude Pro or Max subscription, no key in any file (recommended):
   claude setup-token                    # prints a long-lived token
   read -rs ANTHROPIC_OAUTH_TOKEN && export ANTHROPIC_OAUTH_TOKEN   # paste it; nothing is echoed or saved

   # or an existing Pi login:
   pi auth login anthropic
   export BANGENT_PI_AGENT_DIR="$HOME/.pi/agent"

   # or an API key:
   read -rs ANTHROPIC_API_KEY && export ANTHROPIC_API_KEY
   ```

   `BANGENT_PI_MODEL` picks the model (default `claude-sonnet-4-5`). `bun run pi:check` sends one `Hi` with that credential and reports the model and latency.

3. Start:

   ```bash
   bun dev
   ```

   Run it in the same shell as step 2, so it sees those variables. Open http://localhost:3000. Until the one account exists, every page goes to `/setup`, and the log prints `bangent setup token: <token>` once per start; enter it there with an email and a password (at least 8 characters). After that the server has its account and registration is closed; `bun apps/web/server/auth/setup-token.ts` prints a fresh token if you missed the line and no account exists yet. Sessions last 12 hours idle and 30 days at most (`BANGENT_SESSION_IDLE_MS`, `BANGENT_SESSION_ABSOLUTE_MS`). The first line names the provider: `bangent provider: pi (model …) (requested=pi, effective=pi)`. With `BANGENT_PROVIDER=pi` and no credential it says `bangent provider: pi is unavailable: …` and every chat answers with that error; it never falls back to fake. `bun dev` runs Vite with hot reload and the Bun API on :3001 (`BANGENT_API_PORT`), with `/api` proxied to it; Ctrl-C stops both. For production: `bun run build && bun start` (one server on `PORT`, default 3000). Workspaces live in `~/.local/share/bangent/workspaces` (macOS: `~/Library/Application Support/bangent/workspaces`); `BANGENT_WORKSPACE_ROOT` moves them, never into this repository.

**UI only.** Skip step 2: with no `BANGENT_PROVIDER`, startup says `bangent provider: fake (requested=fake, effective=fake)` and replies are fake. No agent or model runs and nothing is sent anywhere.

## Deploy

On an amd64 Linux VPS with Docker Engine 25+ and Compose v2, where Traefik v3 already serves 80/443 through its Docker provider, optionally behind Cloudflare. No KVM is needed. Commands run from the repository root; compose reads `deploy/.env`. Choices and measurements: `docs/decisions/0005-vps-deploy.md`.

The app has one account, made with a one-time setup token on first start. The agent runs commands in the container as that account. See `docs/decisions/0007-owner-account.md`.

1. Configure:

   ```bash
   cp deploy/.env.example deploy/.env && chmod 600 deploy/.env
   ```

   Set one credential (`docs/local-auth.md`): `ANTHROPIC_OAUTH_TOKEN` from `claude setup-token` (recommended), or `ANTHROPIC_API_KEY`. `BANGENT_PROVIDER=fake` runs the UI with stub replies and no credential. To use a Pi login instead, set `BANGENT_PI_AGENT_DIR=/data/pi-agent` and, after step 2, log in once:

   ```bash
   docker compose -f deploy/docker-compose.yml exec bangent sh -c 'mkdir -p /data/pi-agent && PI_CODING_AGENT_DIR=/data/pi-agent node /app/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js auth login anthropic'
   docker compose -f deploy/docker-compose.yml restart
   ```

   Set `BANGENT_HOST` to the public host name and `TRAEFIK_NETWORK` to the external Docker network Traefik watches (`docker network ls`). `TRAEFIK_ENTRYPOINT` is Traefik's HTTPS entrypoint (default `websecure`). `TRAEFIK_CERTRESOLVER` is its certificate resolver; leave it empty when Traefik's default certificate covers the host, such as a Cloudflare origin certificate.

2. Build and start:

   ```bash
   docker compose -f deploy/docker-compose.yml up -d --build
   ```

   The first start with no account logs `bangent setup token: <token>`. Open `https://<BANGENT_HOST>/setup`, enter the token, an email and a password; you are signed in and the token is gone. Missed the line? `docker compose -f deploy/docker-compose.yml exec bangent bun /app/apps/web/server/auth/setup-token.ts` prints a new one while no account exists. Settings and sessions made before setup belong to the account afterwards.

   The container serves the UI and `/api` over plain HTTP on `PORT` (default 3000), published on `127.0.0.1` only. Traefik reaches it over `TRAEFIK_NETWORK` through the labels in `deploy/docker-compose.yml` and terminates TLS. With Cloudflare, use SSL mode Full (strict). Traefik's `X-Forwarded-Proto`, `X-Forwarded-Host` and `X-Forwarded-Port` give the server its public URL. Chat streams are sent with `Cache-Control: no-cache, no-transform` and `X-Accel-Buffering: no`; do not add a compress middleware to this router.

3. Check:

   ```bash
   docker compose -f deploy/docker-compose.yml ps
   docker compose -f deploy/docker-compose.yml exec bangent bun /app/scripts/healthcheck.ts
   docker compose -f deploy/docker-compose.yml logs -f
   ```

   The health check reads the public `GET /api/health`, which answers only `{"ok":true}` (200) or `{"ok":false}` (503) and prints `healthy` or `unhealthy: …`. A container with no account, or with `pi` and no credential yet, is healthy, so the proxy serves `/setup` and `/settings`. `pi` with a credential but an unusable setting is unhealthy; the startup log line `bangent provider: …` says why. Traefik routes only to a healthy container. Signed in, `/api/config` and `/settings` show the provider and the last error. No output shows a credential's value.

4. Keep the data: sessions, workspaces, attachments and Pi state live in the volume `bangent_data` at `/data`, and survive `down`, `up --build` and host restarts (not `down -v`). Back it up while stopped:

   ```bash
   docker compose -f deploy/docker-compose.yml stop
   docker run --rm -v bangent_data:/data:ro -v "$PWD":/backup debian:trixie-slim tar czf /backup/bangent-data.tgz -C /data .
   docker compose -f deploy/docker-compose.yml start
   ```

## 部署

适用于 amd64 Linux VPS：Docker Engine 25+ 与 Compose v2，Traefik v3 已通过 Docker provider 占用 80/443，前面可以有 Cloudflare。不需要 KVM。命令在仓库根目录执行；compose 读取 `deploy/.env`。取舍与实测见 `docs/decisions/0005-vps-deploy.md`。

应用只有一个账户，首次启动时用一次性设置令牌创建。agent 以该账户的名义在容器内执行命令。见 `docs/decisions/0007-owner-account.md`。

1. 配置：

   ```bash
   cp deploy/.env.example deploy/.env && chmod 600 deploy/.env
   ```

   设置一种凭据（见 `docs/local-auth.md`）：`ANTHROPIC_OAUTH_TOKEN`，由 `claude setup-token` 生成（推荐）；或 `ANTHROPIC_API_KEY`。`BANGENT_PROVIDER=fake` 只运行界面，回复为占位文本，不需要凭据。若用 Pi 登录，设置 `BANGENT_PI_AGENT_DIR=/data/pi-agent`，完成第 2 步后登录一次：

   ```bash
   docker compose -f deploy/docker-compose.yml exec bangent sh -c 'mkdir -p /data/pi-agent && PI_CODING_AGENT_DIR=/data/pi-agent node /app/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js auth login anthropic'
   docker compose -f deploy/docker-compose.yml restart
   ```

   `BANGENT_HOST` 设为公开域名，`TRAEFIK_NETWORK` 设为 Traefik 监听的外部 Docker 网络（`docker network ls`）。`TRAEFIK_ENTRYPOINT` 是 Traefik 的 HTTPS 入口（默认 `websecure`）。`TRAEFIK_CERTRESOLVER` 是证书解析器；若 Traefik 的默认证书已覆盖该域名（例如 Cloudflare 源站证书），留空。

2. 构建并启动：

   ```bash
   docker compose -f deploy/docker-compose.yml up -d --build
   ```

   没有账户时首次启动会在日志中打印 `bangent setup token: <token>`。打开 `https://<BANGENT_HOST>/setup`，填入令牌、邮箱和密码；提交后即登录，令牌随即失效。错过了这一行？在尚无账户时运行 `docker compose -f deploy/docker-compose.yml exec bangent bun /app/apps/web/server/auth/setup-token.ts` 会打印新令牌。设置完成前已有的设置和会话归该账户所有。

   容器在 `PORT`（默认 3000）上以纯 HTTP 提供界面和 `/api`，只发布到 `127.0.0.1`。Traefik 按 `deploy/docker-compose.yml` 中的 labels 经 `TRAEFIK_NETWORK` 访问容器，并终止 TLS。使用 Cloudflare 时，SSL 模式选 Full (strict)。服务器根据 Traefik 的 `X-Forwarded-Proto`、`X-Forwarded-Host`、`X-Forwarded-Port` 还原公开 URL。聊天流带 `Cache-Control: no-cache, no-transform` 与 `X-Accel-Buffering: no`；不要给这个路由加压缩中间件。

3. 检查：

   ```bash
   docker compose -f deploy/docker-compose.yml ps
   docker compose -f deploy/docker-compose.yml exec bangent bun /app/scripts/healthcheck.ts
   docker compose -f deploy/docker-compose.yml logs -f
   ```

   健康检查读取公开的 `GET /api/health`，它只返回 `{"ok":true}`（200）或 `{"ok":false}`（503），并打印 `healthy` 或 `unhealthy: …`。尚无账户、或 `pi` 还没有凭据的容器都算健康，代理仍会转发 `/setup` 与 `/settings`。`pi` 已有凭据但某项设置不可用时为不健康，启动日志中的 `bangent provider: …` 一行给出原因。Traefik 只把流量转给健康的容器。登录后，`/api/config` 与 `/settings` 显示 provider 和最近的错误。任何输出都不含凭据的值。

4. 保留数据：会话、工作区、附件和 Pi 状态都在卷 `bangent_data`（挂载于 `/data`），`down`、`up --build` 和主机重启后都在（`down -v` 除外）。停止后备份：

   ```bash
   docker compose -f deploy/docker-compose.yml stop
   docker run --rm -v bangent_data:/data:ro -v "$PWD":/backup debian:trixie-slim tar czf /backup/bangent-data.tgz -C /data .
   docker compose -f deploy/docker-compose.yml start
   ```

## Layout

```
apps/web        Bun server + TanStack Start app
packages/ui     Base UI widget wrappers and UI SDK behaviors, StyleX styles
docs            decisions, spikes, notes
```
