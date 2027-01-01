# bangent

English · [简体中文](README.zh-CN.md)

Bangent is a self-hosted personal computer for [Pi](https://pi.dev). Start from Web or Android, keep your projects and chats when a device goes offline and run commands on machines you own. One owner per installation. Pre-alpha.

- **[Deploy on your Cloudflare account](docs/cloudflare.md)** for chat and project files without an always-on host. [Pair a device](docs/node.md) to use its tools, GPU or extra storage. Run commands directly with local permission or opt into Docker isolation. No central service or Bangent account.
- **[Run Docker Compose](#deploy)** on a single host for a persistent Linux sandbox, local Pi session files and CLI extensions. This remains an independent installation. [Migrate a project](docs/cloudflare.md#move-from-compose) only after backing it up.

The operational examples below use Compose. Worker secrets, limits and supported tools are in the Cloudflare guide.

## See what needs you when you return

Pi keeps working when you leave. Open the conversation list on Web or Android to see which chats need input, have a new reply or failed. Viewing the latest result clears its marker across devices. Stopping a run isn't a failure, and a new run replaces the previous marker. These are in-app updates, not system notifications.

For optional lock-screen alerts, subscribe to an access-controlled private topic in the [ntfy](https://ntfy.sh/) mobile app. Set `BANGENT_NTFY_URL=https://ntfy.example.com/topic` (letters, digits, underscores or hyphens in the topic) and `BANGENT_NTFY_TOKEN` (publish only) in `deploy/.env`, then run `docker compose up -d --wait agent`. Keep the token out of the URL. Off by default.

The agent only sends for the owner's private, unarchived chats still unread after 15 seconds. The service sees the time and outcome, never the project, title, transcript or chat link. Reading, sharing, archiving, deleting or starting another run cancels pending alerts. Transient failures retry once a minute for up to 10 minutes from completion. Delivery can be missed or duplicated; it never marks a result read.

## Revise a reply on the web

Try “How could we spend Saturday by the lake? We haven't picked a start time yet.” Depending on the model's reply, you might get just text or a plan you can adjust.

If the start time is editable, try 10:30. That's local: it doesn't call Pi or sync with your message draft. Choose **Add changes to message** to review or remove the changes, then send when ready. Only a successful send records those changes in the chat and updates the current plan. If the plan has changed, check it again before sending.

Asking about rain doesn't approve a change. If Pi suggests replacing the afternoon walk with a museum visit, check the item and its new value before choosing **Apply change**. While available, **Undo change** restores just that item, not the start time. Neither button calls the model.

Only replies with **Add changes to message** let you send edits; once you’ve sent or applied a change, new tasks in the same chat offer only local adjustments or text, so you can start a new chat if you want to submit edits separately.

Bangent supports a subset of [Open Intelligent UI](https://github.com/thesysdev/open-intelligent-ui): short text and number inputs, checkboxes, single choices and local calculations. Controls can't run code, open links or fetch data. Older clients show new replies as text. If generation stops or the controls can't be displayed, you get the available text or a retry notice. Requested code stays code.

## Ask for a follow-up in chat

In a private chat, try “Remind me in 20 minutes to review the release”, “Every morning at 9, show me this project's progress”, or “Tell me when CI finishes on markbang/bangent#58”. Review the time or target in the confirmation. Ask “What's scheduled here?” or “Cancel the digest” in the same chat. Web and Android send the device time zone; daily schedules keep the confirmed zone.

The agent saves the schedule, then adds a note to the idle chat without starting a model run. It catches up after downtime, not once per missed day. Sharing, archiving or deleting the destination cancels its schedules. A daily digest checks up to three other recent private, idle chats in the same account and project. It starts with the last 24 hours, **copies** only new latest replies and stays silent if nothing changed. On Web, select a title to return to the source. Deleting a source cannot retract a delivered copy. Ask “Move the digest to 10” in the original chat to change the time without repeating excerpts.

“Tell me when CI finishes” reports once. To keep watching after failures, say “Watch this PR until all required checks pass. Don't merge.” Each commit gets at most one failure notice. It lists the required checks that failed, with links to details when available. The watch succeeds only when every required status check on the current commit explicitly succeeds. Skipped and neutral results don't count. If the same app reports multiple runs of a required check, the watch waits for a clear result. If the PR closes or merges, the target branch has no required checks, or the agent can't verify the requirements, it stops and tells you why.

In the original private chat, ask “Pause the digest” or “Resume watching PR #58”. On Web, open **… → Ongoing follow-ups** to see what’s running or paused. Choose a watch or digest and confirm **Pause**, **Resume** or **Cancel follow-up**. Pausing keeps the schedule and stops checks and deliveries. Resuming checks the latest commit without repeating past alerts, or waits for the next daily time in the original zone. Nothing missed is replayed. The 24-hour limit keeps running while paused: resuming after the deadline sends one expiry notice and ends the watch. Cancelling removes the schedule.

CI watches are owner-only. In the remote sandbox, install a recent [GitHub CLI](https://cli.github.com/) and run `docker compose exec sandbox gh auth login` from the Compose directory. Checks are read-only every two minutes for up to 24 hours. A one-time watch uses `gh pr checks`; a continuing watch uses `gh api` to read the PR, checks, branch protection and active rules. Neither merges, reruns checks or deploys. No GitHub access is needed for reminders or digests.

## Pick up a project in a fresh chat

Open a private chat in the same project and ask “Where did we leave off?” No commands needed. For an immediate handoff, Pi includes completed assistant reply excerpts from up to three recent private chats in this account and project (about 1,000 characters each, from the last 128 KiB of each transcript). It skips archived, deleted and running chats.

You can also ask “Which chat was that in? Link me to it.” Recent replies and matching memory excerpts include a link back to the original chat. A summary alone has no single source. A link doesn’t share the chat or change who can open it. Forks and clones keep their inherited history, but only new turns contribute recent replies or new long-term memories under the new chat’s name.

For longer-term recall, [pi-codex-memory](https://github.com/buYoung/pi-packages/tree/main/apps/pi-codex-memory) runs in the agent after a successful turn and 90 seconds of inactivity by default. It sends recent user and assistant text (not tool results or thinking) and, for consolidation, existing project memories to the chat's model. This uses provider quota: up to 12 background calls per account and project per UTC day. Set `BANGENT_MEMORY_IDLE_MS=0` and restart the agent to disable generation and recall without erasing stored memories or disabling immediate handoffs.

Private chats receive the project summary and relevant excerpts as background, not visible messages. SQLite and Markdown copies live in `project-memory/` beside the agent database. Sharing, archiving or deleting a chat removes its automatic memories and invalidates the summary. Deleting the project through Bangent clears its memories. This cannot retract text already sent to a model or repeated in another chat.

For a reviewed record, optionally use `/handoff` to draft a brief or `/brief` to write, edit or clear it. The brief goes to the model with every project chat request, including shared chats, and takes priority over automatic memories. Deleting a chat keeps the brief; deleting the project removes it. Keep sensitive information out of chats and briefs.

## Set a default for this project

Say “From now on, lead weekly reports with risks.” Check the exact wording and project, then confirm. In another private chat, ask “What defaults have I set here?”, “Put progress first instead” or “Drop that weekly report preference.” A one-off request overrides a default. Defaults never grant permissions.

Up to ten confirmed preferences (200 characters each) are stored per account and project. They work with automatic memory off, survive deletion of the original chat, and are removed with the project. Removing a default stops applying it; it does not erase existing conversations, handoffs or memory excerpts.

## Find a file from another chat

In a new private chat, say “Pick up the weekly report we worked on last time.” Pi can look up recent edits on demand, then read the current file. The lookup returns relative paths and source chat links, not file contents or chat titles.

On the web, choose a project and open **Files** to browse, search or preview its files before sending the first message. This keeps your draft and doesn’t start a chat or run Pi.

In a chat, **Files → Recent edits** lets you preview a file or jump back to the chat that changed it. The list shows the current project files, not saved versions.

Up to four distinct paths come from successful Pi `write` and `edit` calls in the last 128 KiB of each of your eight most recent private, idle chats in this project. Shared, archived or deleted chats are excluded. Shell commands and uploads are not tracked. No extra file or transcript copies are stored.

## Deploy

Use Docker Engine 28+ ([loopback port publishing](https://docs.docker.com/engine/network/port-publishing/)) and Compose v2 on Linux/amd64. Start with a **published [Web release](https://github.com/markbang/bangent/releases/latest)** (`vX.Y.Z`), not a Git tag or an individual image. `v0.14.0` was aborted. GHCR `:latest` is frozen at `v0.13.2`; it does not track GitHub Latest. No source build, domain or reverse proxy is required.

1. Download `docker-compose.yml` and `env.example` from that **same release** into a new `deploy/` directory. Check their SHA-256 values against the release assets.

   ```sh
   cd deploy
   unset BANGENT_VERSION
   cp -n env.example .env && chmod 600 .env
   ```

   Run `openssl rand -hex 32` twice. Put one result in `BANGENT_AGENT_TOKEN` and the other in `BANGENT_SANDBOX_TOKEN` in `.env`. Set your provider variable there (for example `ANTHROPIC_API_KEY`), or choose `BANGENT_PROVIDER=fake` to try it without a model key.

   **For v0.13.2**, change the version line in the historical `.env` to `BANGENT_VERSION=v0.13.2` (the repository templates already pin this version). For releases with `images.json`, leave `BANGENT_VERSION=` empty to use the three verified manifest digests. An explicit version overrides all three.

2. Check that `docker compose config --images` shows only `bangent-server`, `bangent-agent` and `bangent-sandbox` at those digests or the selected release version. Stop on any mismatch. Then run:

   ```sh
   docker compose pull && docker compose up -d --wait --pull never
   ```

3. Open <http://127.0.0.1:3000/setup> and create the owner account. **The first visitor can claim it.** On a remote host, use `ssh -L 3000:127.0.0.1:3000 user@your-server` first. Only the web port is published, on loopback; `PORT` changes its host port. After setup you can route your own HTTPS proxy to it. Have the proxy overwrite forwarded headers and stream responses without buffering. Do not expose `agent` or `sandbox`.

`server` authenticates the browser; `agent` runs Pi; `sandbox` runs tool commands with network access and `sudo`. The sandbox can read and write `/workspace`, including `platform/` and its sessions, but does not mount `/data` or inherit provider keys. Keep credentials out of chats and project files. See [model configuration](docs/local-auth.md).

## Data and upgrades

From `deploy/`, run `docker compose stop` before taking a backup. Back up `.env` and all project volumes to a private location **outside the checkout**, then `docker compose start`. `bangent_data` holds accounts, attachments and the session index; `bangent_workspace` holds projects and Pi sessions; `bangent_sandbox-*` holds installed software and logins. Do not use `down -v` unless you intend to erase them.

To upgrade, read the target Web release notes. Stop writes, back up as above (including the old Compose file) and leave the services stopped. Keep your `.env`, volume names and proxy settings. Replace the Compose file with the release asset, merge any new settings and **replace `BANGENT_VERSION=latest`** with `BANGENT_VERSION=` for a digest-locked bundle, or set the exact published version if keeping a compatible older template. Unset any shell override. Repeat step 2 to switch all three together.

**Do not downgrade in place unless you can verify that all continuing watches have ended.** On the newer version, cancel them in their original chats or let them finish. If already downgraded, upgrade again first; waiting on the old version won't clear them. Before rolling back, check sensitive shares, stop writes and back up. Restore the previous release's Compose file and configuration (use its exact version instead of `latest`), restore the matching volume backup for incompatible data changes, then repeat step 2.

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

With Bun 1.5.0 and Node.js 24.22.3 (CI and container baseline; 22.19+ minimum):

```sh
bun install --frozen-lockfile
bun lint
bun dev
```

Open <http://localhost:3000>. Development defaults to an offline model, but tools are real and run **on the host** unless `BANGENT_SANDBOX_URL` is set. To use a real model, set its provider key in the process environment and start with `BANGENT_PROVIDER=pi bun dev`.

[Contributing](CONTRIBUTING.md) · [Architecture](docs/architecture.md) · [Platform client](docs/platform-client.md) · [Security](SECURITY.md) · [MIT license](LICENSE). The bundled Geist fonts retain their [SIL Open Font License](apps/web/public/assets/geist-1.9.2/OFL.txt).
