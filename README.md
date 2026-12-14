# bangent

English · [简体中文](README.zh-CN.md)

A self-hosted web client for [Pi](https://pi.dev), for one owner. Start a coding session from your phone, inspect tool calls and diffs, and reconnect while Pi keeps working. Bangent uses Pi's tools, extensions and session files. Pre-alpha.

## Pick up a project in a fresh chat

Open a chat in the same project and ask “Where did we leave off?” No command or extra model call is required. Unshared chats automatically use completed assistant reply excerpts from up to three recent chats in this account and project (about 1,000 characters each). Only the last 128 KiB of each transcript is read; archived, deleted and running chats are skipped. User messages, thinking and tool results are not extracted directly, but a reply may quote them. Excerpts go to the current model without storing a separate copy.

For lasting decisions, optionally use `/handoff` to review a model-drafted brief, or `/brief` to write, edit or clear it. While a brief is saved, automatic context only adds newer replies.

Briefs live in the database per account and project, independently of chats. The current brief goes to the model with each chat request. Keep sensitive information out. Deleting a chat keeps the brief; deleting the project through Bangent removes it. Clearing cannot retract text already sent to a model or included in replies.

## Deploy

Use Docker Engine 28+ ([loopback port publishing](https://docs.docker.com/engine/network/port-publishing/)) and Compose v2 on Linux/amd64. You only need the [Compose file](deploy/docker-compose.yml) and [environment example](deploy/.env.example) from the same release. The template pulls `bangent-server`, `bangent-agent` and `bangent-sandbox` from `ghcr.io/markbang`; no source build, domain or reverse proxy is required.

1. From a checkout, prepare the configuration:

   ```sh
   cd deploy
   cp -n .env.example .env && chmod 600 .env
   ```

   Run `openssl rand -hex 32` twice. Put one result in `BANGENT_AGENT_TOKEN` and the other in `BANGENT_SANDBOX_TOKEN` in `.env`. Set your provider variable there (for example `ANTHROPIC_API_KEY`), or choose `BANGENT_PROVIDER=fake` to try it without a model key. Set `BANGENT_VERSION` to a published `vX.Y.Z` tag to pin all three images; the default is `latest`.

2. Pull the images and start the services:

   ```sh
   docker compose pull
   docker compose up -d --wait
   ```

3. Open <http://127.0.0.1:3000/setup> and create the owner account. **The first visitor can claim it.** On a remote host, use `ssh -L 3000:127.0.0.1:3000 user@your-server` first. Only the web port is published, on loopback; `PORT` changes its host port. After setup you can route your own HTTPS proxy to it. Have the proxy overwrite forwarded headers and stream responses without buffering. Do not expose `agent` or `sandbox`.

`server` authenticates the browser; `agent` runs Pi; `sandbox` runs tool commands with network access and `sudo`. The sandbox can read and write `/workspace`, including `platform/` and its sessions, but does not mount `/data` or inherit provider keys. Keep credentials out of chats and project files. See [model configuration](docs/local-auth.md).

## Data and upgrades

From `deploy/`, run `docker compose stop` before taking a backup. Back up `.env` and all project volumes to a private location **outside the checkout**, then `docker compose start`. `bangent_data` holds accounts, attachments and the session index; `bangent_workspace` holds projects and Pi sessions; `bangent_sandbox-*` holds installed software and logins. Do not use `down -v` unless you intend to erase them.

To upgrade, choose the new image tag and run `docker compose pull && docker compose up -d --wait`. Existing three-service deployments keep their volume names. If your old template provided a public route, configure that route separately before switching. To roll back, select the previous tag; restore the matching backup if a database migration changed the schema.

The `bangent_sandbox-*` volumes (`/usr`, `/etc`, `/var`, `/opt`, `/home`, `/root`) keep software and logins installed inside the sandbox across upgrades. Because Docker only populates named volumes when they are empty, OS-level updates from a newer `bangent-sandbox` image (such as Node.js, `ca-certificates`, `ripgrep`, `fd`, or `/etc/sudoers.d/bun`) do not overwrite existing sandbox system volumes automatically — only `/app` updates. To refresh those system volumes from the new image without touching `bangent_data` or `bangent_workspace` (this clears packages and logins installed inside the sandbox):

```sh
docker compose stop sandbox
docker compose rm -f sandbox
docker volume rm bangent_sandbox-usr bangent_sandbox-etc bangent_sandbox-var bangent_sandbox-opt bangent_sandbox-home bangent_sandbox-root
docker compose up -d --wait
```

## Android

`apps/android` is a native Kotlin and Material 3 client for the same API: connect to your instance, sign in, then browse and chat with sessions. Build it with the [Android guide](apps/android/README.md); signed builds are published on the Releases page for `android-v*` tags.

## Local development

With Bun 1.4.5 and Node.js 24.22.3 (CI and container baseline; 22.19+ minimum):

```sh
bun install --frozen-lockfile
bun dev
```

Open <http://localhost:3000>. Development defaults to an offline model, but tools are real and run **on the host** unless `BANGENT_SANDBOX_URL` is set. To use a real model, set its provider key in the process environment and start with `BANGENT_PROVIDER=pi bun dev`.

[Contributing](CONTRIBUTING.md) · [Architecture](docs/architecture.md) · [Platform client](docs/platform-client.md) · [Security](SECURITY.md) · [MIT license](LICENSE). The bundled Geist fonts retain their [SIL Open Font License](apps/web/public/assets/geist-1.9.2/OFL.txt).
