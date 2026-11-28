# bangent

A personal agent that runs on your own computer.

Your project is the main folder, with its `AGENTS.md`, `.pi/` and `.agents/skills` (`docs/decisions/0009-main-folder.md`). Every conversation works on it through a layer of its own: it sees the main folder with its own changes on top, conversations run side by side, and a conversation's changes reach the main folder when you apply them (`docs/decisions/0010-chat-layers.md`). The agent harness (Pi) reads `AGENTS.md`, `.pi/` and `.agents/skills` as the `pi` CLI does, and it and its tools run as you, at the main folder's path, with your shell, `PATH` and logins. Destructive commands go through inline approval first. Checkpoints cover the project directory only; nothing outside it is rolled back. There is no isolation in v0: run it only on code you trust. Isolated execution is future work. The web app is a phone-first chat with the tools' output rendered honestly: diffs, terminals, files.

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

2. Start, with the real agent:

   ```bash
   BANGENT_PROVIDER=pi bun dev
   ```

   Open http://localhost:3000. Until the one account exists, every page goes to `/setup`, and the log prints `bangent setup token: <token>` once per start; enter it there with an email and a password (at least 8 characters). After that the server has its account and registration is closed; `bun apps/web/server/auth/setup-token.ts` prints a fresh token if you missed the line and no account exists yet. Sessions last 12 hours idle and 30 days at most (`BANGENT_SESSION_IDLE_MS`, `BANGENT_SESSION_ABSOLUTE_MS`).

3. Give Pi a model. Pi's own files configure it, in its agent directory beside the database (`.data/agent` here; `docs/local-auth.md`, `docs/decisions/0008-pi-agent-config.md`): `models.json` holds providers and their keys, `settings.json` the default model. The settings page edits both: enter a Pi provider id (`anthropic`, `openai`, `google`, `openrouter`, `deepseek`, …) and its key, then choose the model. A Claude Pro or Max token from `claude setup-token` is a valid `anthropic` key. You can also edit the files, or ask the agent to; a change applies from the next prompt:

   ```json
   { "providers": { "anthropic": { "apiKey": "sk-ant-…" } } }
   ```

   `bun run pi:check` sends one `Hi` on that model and reports the model and latency.

The first log line names the provider: `bangent provider: pi (anthropic/claude-sonnet-4-5) (requested=pi, effective=pi); Pi's files in …`. With no model it says `bangent provider: pi has no model: …` and every chat answers with that; it never falls back to fake. No environment variable configures the model: a key in your shell is not read. `bun dev` runs Vite with hot reload and the Bun API on :3001 (`BANGENT_API_PORT`), with `/api` proxied to it; Ctrl-C stops both. For production: `bun run build && bun start` (one server on `PORT`, default 3000). The main folder is `~/.local/share/bangent/workspaces` (macOS: `~/Library/Application Support/bangent/workspaces`); `BANGENT_WORKSPACE_ROOT` moves it, never into this repository. Conversations need Linux 5.11 or later with unprivileged user namespaces for their layers; on Ubuntu 23.10 and later, `sudo sysctl kernel.apparmor_restrict_unprivileged_userns=0`. Without them the first log line says why and no chat runs. The chat page lists a conversation's changes above the message box: Apply lands them in the main folder, Discard drops them.

**UI only.** Without `BANGENT_PROVIDER`, startup says `bangent provider: fake (requested=fake, effective=fake)` and replies are fake. No agent or model runs and nothing is sent anywhere.

## Deploy

On an amd64 Linux VPS with Docker Engine 25+ and Compose v2, where Traefik v3 already serves 80/443 through its Docker provider, optionally behind Cloudflare. No KVM is needed. Each conversation's commands mount an overlay in a user namespace of their own, so the compose file runs the container with `seccomp=unconfined` and `apparmor=unconfined`; on an Ubuntu 23.10 or later host, also run `sudo sysctl kernel.apparmor_restrict_unprivileged_userns=0`. Commands run from the repository root; compose reads `deploy/.env`. Choices and measurements: `docs/decisions/0005-vps-deploy.md`.

The app has one account, made with a one-time setup token on first start. The agent runs commands in the container as that account. See `docs/decisions/0007-owner-account.md`.

1. Configure:

   ```bash
   cp deploy/.env.example deploy/.env && chmod 600 deploy/.env
   ```

   No model key goes in this file: Pi's keys live in `/data/agent/models.json` on the data volume, entered on the settings page after step 2 (`docs/local-auth.md`). `BANGENT_PROVIDER=fake` runs the UI with stub replies and no model. Set `BANGENT_HOST` to the public host name and `TRAEFIK_NETWORK` to the external Docker network Traefik watches (`docker network ls`). `TRAEFIK_ENTRYPOINT` is Traefik's HTTPS entrypoint (default `websecure`). `TRAEFIK_CERTRESOLVER` is its certificate resolver; leave it empty when Traefik's default certificate covers the host, such as a Cloudflare origin certificate.

2. Build and start:

   ```bash
   docker compose -f deploy/docker-compose.yml up -d --build
   ```

   The first start with no account logs `bangent setup token: <token>`. Open `https://<BANGENT_HOST>/setup`, enter the token, an email and a password; you are signed in and the token is gone. Missed the line? `docker compose -f deploy/docker-compose.yml exec bangent bun /app/apps/web/server/auth/setup-token.ts` prints a new one while no account exists. Sessions made before setup belong to the account afterwards. Then open `/settings`, enter a provider and its key, and choose the model; the next chat uses them.

   Upgrading from a version that took keys from `.env`: a key saved on the settings page moves to `/data/agent` on the first start and the log says so; conversations made before keep their folders under `/data/workspaces`. A key in `deploy/.env` (`ANTHROPIC_OAUTH_TOKEN`, `ANTHROPIC_API_KEY`) is no longer read: enter it on the settings page, then delete it from `.env`. `BANGENT_PI_MODEL` or `BANGENT_PI_AGENT_DIR` in `.env` stops the start and names what replaces it.

   The container serves the UI and `/api` over plain HTTP on `PORT` (default 3000), published on `127.0.0.1` only. Traefik reaches it over `TRAEFIK_NETWORK` through the labels in `deploy/docker-compose.yml` and terminates TLS. With Cloudflare, use SSL mode Full (strict). Traefik's `X-Forwarded-Proto`, `X-Forwarded-Host` and `X-Forwarded-Port` give the server its public URL. Chat streams are sent with `Cache-Control: no-cache, no-transform` and `X-Accel-Buffering: no`; do not add a compress middleware to this router.

3. Check:

   ```bash
   docker compose -f deploy/docker-compose.yml ps
   docker compose -f deploy/docker-compose.yml exec bangent bun /app/scripts/healthcheck.ts
   docker compose -f deploy/docker-compose.yml logs -f
   ```

   The health check reads the public `GET /api/health`, which answers only `{"ok":true}` (200) or `{"ok":false}` (503) and prints `healthy` or `unhealthy: …`. A container with no account, or with `pi` and no model yet, is healthy, so the proxy serves `/setup` and `/settings`. Only a Pi that cannot start at all is unhealthy; the startup log line `bangent provider: …` says why. Traefik routes only to a healthy container. Signed in, `/api/config` and `/settings` show the model and the last error. No output shows a key.

4. Keep the data: sessions, attachments, Pi's files (`/data/agent`, whose `models.json` holds the keys), the conversations' layers (`/data/layers`) and Pi's state live in the volume `bangent_data` at `/data`; the main folder, your project, in the volume `bangent_workspace` at `/workspace`. Both survive `down`, `up --build` and host restarts (not `down -v`). Back them up while stopped, and keep the backup as private as the keys:

   ```bash
   docker compose -f deploy/docker-compose.yml stop
   docker run --rm -v bangent_data:/data:ro -v bangent_workspace:/workspace:ro -v "$PWD":/backup debian:trixie-slim tar czf /backup/bangent.tgz /data /workspace
   docker compose -f deploy/docker-compose.yml start
   ```

## 部署

适用于 amd64 Linux VPS：Docker Engine 25+ 与 Compose v2，Traefik v3 已通过 Docker provider 占用 80/443，前面可以有 Cloudflare。不需要 KVM。每个对话的命令都在自己的用户命名空间里挂载 overlay，所以 compose 文件以 `seccomp=unconfined` 和 `apparmor=unconfined` 运行容器；主机是 Ubuntu 23.10 或更新版本时，还要执行 `sudo sysctl kernel.apparmor_restrict_unprivileged_userns=0`。命令在仓库根目录执行；compose 读取 `deploy/.env`。取舍与实测见 `docs/decisions/0005-vps-deploy.md`。

应用只有一个账户，首次启动时用一次性设置令牌创建。agent 以该账户的名义在容器内执行命令。见 `docs/decisions/0007-owner-account.md`。

1. 配置：

   ```bash
   cp deploy/.env.example deploy/.env && chmod 600 deploy/.env
   ```

   这个文件里不放模型密钥：Pi 的密钥在数据卷上的 `/data/agent/models.json`，完成第 2 步后在设置页填写（见 `docs/local-auth.md`）。`BANGENT_PROVIDER=fake` 只运行界面，回复为占位文本，不运行模型。`BANGENT_HOST` 设为公开域名，`TRAEFIK_NETWORK` 设为 Traefik 监听的外部 Docker 网络（`docker network ls`）。`TRAEFIK_ENTRYPOINT` 是 Traefik 的 HTTPS 入口（默认 `websecure`）。`TRAEFIK_CERTRESOLVER` 是证书解析器；若 Traefik 的默认证书已覆盖该域名（例如 Cloudflare 源站证书），留空。

2. 构建并启动：

   ```bash
   docker compose -f deploy/docker-compose.yml up -d --build
   ```

   没有账户时首次启动会在日志中打印 `bangent setup token: <token>`。打开 `https://<BANGENT_HOST>/setup`，填入令牌、邮箱和密码；提交后即登录，令牌随即失效。错过了这一行？在尚无账户时运行 `docker compose -f deploy/docker-compose.yml exec bangent bun /app/apps/web/server/auth/setup-token.ts` 会打印新令牌。设置完成前已有的会话归该账户所有。之后打开 `/settings`，填入 provider 和它的密钥，再选模型；下一次对话就会用上。

   从 `.env` 读密钥的旧版本升级：在设置页保存过的密钥会在首次启动时移到 `/data/agent`，日志会说明；之前的对话仍用 `/data/workspaces` 下原来的文件夹。`deploy/.env` 里的密钥（`ANTHROPIC_OAUTH_TOKEN`、`ANTHROPIC_API_KEY`）不再读取：请在设置页重新填写，然后从 `.env` 删除。`.env` 里若还有 `BANGENT_PI_MODEL` 或 `BANGENT_PI_AGENT_DIR`，服务会拒绝启动，并说明用什么代替。

   容器在 `PORT`（默认 3000）上以纯 HTTP 提供界面和 `/api`，只发布到 `127.0.0.1`。Traefik 按 `deploy/docker-compose.yml` 中的 labels 经 `TRAEFIK_NETWORK` 访问容器，并终止 TLS。使用 Cloudflare 时，SSL 模式选 Full (strict)。服务器根据 Traefik 的 `X-Forwarded-Proto`、`X-Forwarded-Host`、`X-Forwarded-Port` 还原公开 URL。聊天流带 `Cache-Control: no-cache, no-transform` 与 `X-Accel-Buffering: no`；不要给这个路由加压缩中间件。

3. 检查：

   ```bash
   docker compose -f deploy/docker-compose.yml ps
   docker compose -f deploy/docker-compose.yml exec bangent bun /app/scripts/healthcheck.ts
   docker compose -f deploy/docker-compose.yml logs -f
   ```

   健康检查读取公开的 `GET /api/health`，它只返回 `{"ok":true}`（200）或 `{"ok":false}`（503），并打印 `healthy` 或 `unhealthy: …`。尚无账户、或 `pi` 还没有模型的容器都算健康，代理仍会转发 `/setup` 与 `/settings`。只有 Pi 根本无法启动时才算不健康，启动日志中的 `bangent provider: …` 一行给出原因。Traefik 只把流量转给健康的容器。登录后，`/api/config` 与 `/settings` 显示模型和最近的错误。任何输出都不含密钥。

4. 保留数据：会话、附件、Pi 的配置（`/data/agent`，其中 `models.json` 存有密钥）、每个对话的 layer（`/data/layers`）和 Pi 的状态在卷 `bangent_data`（挂载于 `/data`）；主文件夹，也就是你的项目，在卷 `bangent_workspace`（挂载于 `/workspace`）。两者在 `down`、`up --build` 和主机重启后都在（`down -v` 除外）。停止后备份，备份要和密钥一样妥善保管：

   ```bash
   docker compose -f deploy/docker-compose.yml stop
   docker run --rm -v bangent_data:/data:ro -v bangent_workspace:/workspace:ro -v "$PWD":/backup debian:trixie-slim tar czf /backup/bangent.tgz /data /workspace
   docker compose -f deploy/docker-compose.yml start
   ```

## Layout

```
apps/web        Bun server + TanStack Start app
packages/ui     Base UI widget wrappers and UI SDK behaviors, StyleX styles
docs            decisions, spikes, notes
```
