# bangent

Pi on your own server, from your phone.

bangent runs [Pi](https://pi.dev) inside its server, through Pi's SDK, put together the way the `pi` CLI puts it together (`docs/decisions/0013-pi-in-the-server.md`): in a project directory, with every built-in tool, extension, skill, prompt template and MCP server on, so a Pi extension works unchanged. Its configuration is the platform's: an agent directory beside the server's data, never your `~/.pi/agent`. The server holds no state of its own; Pi's session files are the conversations. The web app is a window on that Pi: its replies, tool calls and diffs, `/` commands, `!` commands, model and thinking level, extension dialogs, fork and clone. A run belongs to Pi, not to the page: lock the phone and it keeps going; open the page again and it picks the stream back up.

bangent adds no sandbox and no approval. Isolation is the environment it runs in: on a VPS, the container. An owner who wants approvals installs an extension that asks; its dialog appears above the composer.

## Status

Pre-alpha. One owner, one server (`docs/decisions/0005-vps-deploy.md`, `docs/decisions/0007-owner-account.md`).

## Stack

| Layer | Choice |
|---|---|
| Agent | [Pi](https://pi.dev) 1.6.1 SDK in the server process, one `AgentSessionRuntime` per session in use |
| Server | Bun + Hono for `/api` and SSE; TanStack Start for SSR |
| Wire | Pi's own RPC records, folded into one view by a reducer the server and the page share (`packages/protocol`) |
| Widgets | Base UI (`@base-ui/react`) |
| Behaviors | UI SDK (`@ui-sdk/core`, `@ui-sdk/react`), only what Base UI does not ship |
| Visual design / 视觉基准 | [Vercel Geist](https://vercel.com/geist/introduction), applied through [Bangent's StyleX tokens and shared controls](DESIGN.md#page-rules) |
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

3. Give Pi a model. Pi's agent directory is `agent` beside the database (`.data/agent`), or `PI_CODING_AGENT_DIR` when you set it (`docs/local-auth.md`). Extensions, skills and prompt templates go in it as they would in `~/.pi/agent`. Pi also reads the server's environment, as the CLI reads a shell's. The settings page edits `models.json` and `settings.json` there: enter a Pi provider id (`anthropic`, `openai`, `google`, `openrouter`, `deepseek`, …) and its key, then choose the model. A Claude Pro or Max token from `claude setup-token` is a valid `anthropic` key. `bun run pi:check` sends one `Hi` on that model and reports the model and latency.

Projects are the workspace root and each directory directly in it: `BANGENT_WORKSPACE_ROOT`, by default `~/.local/share/bangent/workspaces` (macOS: `~/Library/Application Support/bangent/workspaces`), never inside this repository. New chat asks which one when there is more than one. A project with its own `.pi/` or `.agents/skills` is asked about first, with the CLI's trust choices, and the answer is saved in Pi's `trust.json`.

The first log line names what Pi starts on: `bangent provider: pi (anthropic/claude-sonnet-4-5) …`, or why there is none. `bun dev` runs Vite with hot reload and the Bun API on :3001 (`BANGENT_API_PORT`), with `/api` proxied to it; Ctrl-C stops both. For production: `bun run build && bun start` (one server on `PORT`, default 3000). An unwatched, idle session closes after 10 minutes (`BANGENT_PI_IDLE_MS`); an open one takes about 1 MB.

**UI only.** Without `BANGENT_PROVIDER`, the same Pi runs on a local stub model, offline: `bangent provider: fake (fake/fake-1)`. Its tools and extensions are real and work in the project.

## Deploy

On an amd64 Linux VPS with Docker Engine 25+ and Compose v2, where Traefik v3 already serves 80/443 through its Docker provider, optionally behind Cloudflare. No KVM is needed. The container is Pi's boundary: Pi runs in the server, and its commands run in the container as its user, with git, ripgrep, fd, ssh, curl, Node and npm, and reach the network. `/data/agent` is the platform's configuration of Pi: put extensions, skills and prompt templates there. Commands run from the repository root; compose reads `deploy/.env`. Choices and measurements: `docs/decisions/0005-vps-deploy.md`.

The app has one account: the admin, made on the first visit to `/setup`. See `docs/decisions/0007-owner-account.md`.

1. Configure:

   ```bash
   cp deploy/.env.example deploy/.env && chmod 600 deploy/.env
   ```

   Pi's keys live in `/data/agent/models.json` on the data volume, entered on the settings page after step 2 (`docs/local-auth.md`); Pi also gets this file's variables, as it would a shell's. `BANGENT_PROVIDER=fake` runs Pi on a local stub model. Set `BANGENT_HOST` to the public host name and `TRAEFIK_NETWORK` to the external Docker network Traefik watches (`docker network ls`). `TRAEFIK_ENTRYPOINT` is Traefik's HTTPS entrypoint (default `websecure`). `TRAEFIK_CERTRESOLVER` is its certificate resolver; leave it empty when Traefik's default certificate covers the host, such as a Cloudflare origin certificate.

2. Build and start:

   ```bash
   docker compose -f deploy/docker-compose.yml up -d --build
   ```

   Open `https://<BANGENT_HOST>/setup` as soon as the container is up and enter an email and a password; that account is the admin, you are signed in, and registration is closed. Until then, whoever reaches the page first becomes the admin. Sessions made before setup belong to the account afterwards. Then open `/settings`, enter a provider and its key, and choose the model; the next chat uses them.

   Clone projects into `/workspace`, each in a directory of its own (`docker compose -f deploy/docker-compose.yml exec bangent git clone … /workspace/<name>`), or ask Pi to in a session at the root. `HOME` is `/data/home`, so git and ssh setup made there survives upgrades.

   Upgrading from a version with chat layers: back up `/data` first; migration 0008 drops the old transcript copies. Earlier sessions keep their Pi session files and run where they ran; changes never applied from a layer stay under `/data/layers/<session>/upper` and the log says so. `BANGENT_PI_MODEL` or `BANGENT_PI_AGENT_DIR` in `.env` stops the start and names what replaces it.

   The container serves the UI and `/api` over plain HTTP on `PORT` (default 3000), published on `127.0.0.1` only. Traefik reaches it over `TRAEFIK_NETWORK` through the labels in `deploy/docker-compose.yml` and terminates TLS. With Cloudflare, use SSL mode Full (strict). Traefik's `X-Forwarded-Proto`, `X-Forwarded-Host` and `X-Forwarded-Port` give the server its public URL. Chat streams are sent with `Cache-Control: no-cache, no-transform` and `X-Accel-Buffering: no`; do not add a compress middleware to this router.

3. Check:

   ```bash
   docker compose -f deploy/docker-compose.yml ps
   docker compose -f deploy/docker-compose.yml exec bangent bun /app/scripts/healthcheck.ts
   docker compose -f deploy/docker-compose.yml logs -f
   ```

   The health check reads the public `GET /api/health`, which answers only `{"ok":true}` (200) or `{"ok":false}` (503) and prints `healthy` or `unhealthy: …`. A container with no account, or with `pi` and no model yet, is healthy, so the proxy serves `/setup` and `/settings`. Only a Pi that cannot start at all is unhealthy; the startup log line `bangent provider: …` says why. Traefik routes only to a healthy container. Signed in, `/api/config` and `/settings` show the model and any problem with Pi's files. No output shows a key.

4. Keep the data: accounts and the session index, attachments, Pi's agent directory (`/data/agent`: `models.json` with the keys, and `sessions/` with every conversation) and `HOME` live in the volume `bangent_data` at `/data`; the projects in the volume `bangent_workspace` at `/workspace`. Both survive `down`, `up --build` and host restarts (not `down -v`). Back them up while stopped, and keep the backup as private as the keys:

   ```bash
   docker compose -f deploy/docker-compose.yml stop
   docker run --rm -v bangent_data:/data:ro -v bangent_workspace:/workspace:ro -v "$PWD":/backup debian:trixie-slim tar czf /backup/bangent.tgz /data /workspace
   docker compose -f deploy/docker-compose.yml start
   ```

## 部署

适用于 amd64 Linux VPS：Docker Engine 25+ 与 Compose v2，Traefik v3 已通过 Docker provider 占用 80/443，前面可以有 Cloudflare。不需要 KVM。容器就是 Pi 的边界：Pi 运行在服务端进程里，它执行的命令以容器用户身份在容器内运行，自带 git、ripgrep、fd、ssh、curl、Node 和 npm，可以访问网络。`/data/agent` 是平台为 Pi 提供的配置：扩展、skills 和 prompt 模板放在那里。命令在仓库根目录执行；compose 读取 `deploy/.env`。取舍与实测见 `docs/decisions/0005-vps-deploy.md`。

应用只有一个账户：首次访问 `/setup` 时创建的管理员。见 `docs/decisions/0007-owner-account.md`。

1. 配置：

   ```bash
   cp deploy/.env.example deploy/.env && chmod 600 deploy/.env
   ```

   Pi 的密钥在数据卷上的 `/data/agent/models.json`，完成第 2 步后在设置页填写（见 `docs/local-auth.md`）；这个文件里的变量也会传给 Pi，就像在 shell 里一样。`BANGENT_PROVIDER=fake` 让 Pi 跑在本地的占位模型上。`BANGENT_HOST` 设为公开域名，`TRAEFIK_NETWORK` 设为 Traefik 监听的外部 Docker 网络（`docker network ls`）。`TRAEFIK_ENTRYPOINT` 是 Traefik 的 HTTPS 入口（默认 `websecure`）。`TRAEFIK_CERTRESOLVER` 是证书解析器；若 Traefik 的默认证书已覆盖该域名（例如 Cloudflare 源站证书），留空。

2. 构建并启动：

   ```bash
   docker compose -f deploy/docker-compose.yml up -d --build
   ```

   容器启动后立即打开 `https://<BANGENT_HOST>/setup`，填入邮箱和密码；该账户即管理员，提交后即登录，注册随即关闭。在此之前，谁先打开这个页面谁就成为管理员。设置完成前已有的会话归该账户所有。之后打开 `/settings`，填入 provider 和它的密钥，再选模型；下一次对话就会用上。

   把项目 clone 到 `/workspace` 下，每个项目一个目录（`docker compose -f deploy/docker-compose.yml exec bangent git clone … /workspace/<name>`），也可以在根目录的会话里让 Pi 去 clone。`HOME` 是 `/data/home`，在那里配置的 git 和 ssh 升级后仍在。

   从带对话 layer 的旧版本升级：先备份 `/data`，迁移 0008 会删掉旧的对话副本。之前的会话保留各自的 Pi 会话文件，仍在原来的目录里运行；layer 里从未应用的改动留在 `/data/layers/<session>/upper`，日志会说明。`.env` 里若还有 `BANGENT_PI_MODEL` 或 `BANGENT_PI_AGENT_DIR`，服务会拒绝启动，并说明用什么代替。

   容器在 `PORT`（默认 3000）上以纯 HTTP 提供界面和 `/api`，只发布到 `127.0.0.1`。Traefik 按 `deploy/docker-compose.yml` 中的 labels 经 `TRAEFIK_NETWORK` 访问容器，并终止 TLS。使用 Cloudflare 时，SSL 模式选 Full (strict)。服务器根据 Traefik 的 `X-Forwarded-Proto`、`X-Forwarded-Host`、`X-Forwarded-Port` 还原公开 URL。聊天流带 `Cache-Control: no-cache, no-transform` 与 `X-Accel-Buffering: no`；不要给这个路由加压缩中间件。

3. 检查：

   ```bash
   docker compose -f deploy/docker-compose.yml ps
   docker compose -f deploy/docker-compose.yml exec bangent bun /app/scripts/healthcheck.ts
   docker compose -f deploy/docker-compose.yml logs -f
   ```

   健康检查读取公开的 `GET /api/health`，它只返回 `{"ok":true}`（200）或 `{"ok":false}`（503），并打印 `healthy` 或 `unhealthy: …`。尚无账户、或 `pi` 还没有模型的容器都算健康，代理仍会转发 `/setup` 与 `/settings`。只有 Pi 根本无法启动时才算不健康，启动日志中的 `bangent provider: …` 一行给出原因。Traefik 只把流量转给健康的容器。登录后，`/api/config` 与 `/settings` 显示模型以及 Pi 配置文件的问题。任何输出都不含密钥。

4. 保留数据：账户与会话索引、附件、Pi 的 agent 目录（`/data/agent`：`models.json` 存有密钥，`sessions/` 存着全部对话）和 `HOME` 在卷 `bangent_data`（挂载于 `/data`）；项目在卷 `bangent_workspace`（挂载于 `/workspace`）。两者在 `down`、`up --build` 和主机重启后都在（`down -v` 除外）。停止后备份，备份要和密钥一样妥善保管：

   ```bash
   docker compose -f deploy/docker-compose.yml stop
   docker run --rm -v bangent_data:/data:ro -v bangent_workspace:/workspace:ro -v "$PWD":/backup debian:trixie-slim tar czf /backup/bangent.tgz /data /workspace
   docker compose -f deploy/docker-compose.yml start
   ```

## Layout

```
apps/web           TanStack Start app, and the Bun entry that serves it with the API
packages/server    the API: Hono app, stores, one Pi per session in use; runs alone with `bun packages/server/src/serve.ts`
packages/protocol  the API contract: paths, request and answer types, error codes, Pi's records and the reducer over them
packages/sdk       typed client of the API, for every client
packages/ui        Base UI widget wrappers and UI SDK behaviors, StyleX styles
docs               decisions, spikes, notes
```
