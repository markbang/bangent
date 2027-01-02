# Deploy Bangent in your Cloudflare account

[简体中文](cloudflare.zh-CN.md) · [Architecture](architecture.md) · [Pi runtime](runtime.md) · [Node installation](node.md)
**[Home, skills and Pi extensions](pi-resources.md)**: global resources live in `Home`. Enable Cloudflare adapters under Settings → Pi extensions.


One owner per deployment. Cloudflare stores your chats and projects and connects your devices. No Bangent account, public relay, always-on host or inbound device port. Chat, search and edit cloud files without a node. **Commands** require a paired device. Authorize native commands on the device or opt into Docker isolation. Your existing Compose instance stays separate.

## First deployment

1. Enable Workers Paid, R2 and a workers.dev subdomain in your own Cloudflare account. Use Git, Bun 1.5.0+ and Node.js 24.22.3 (minimum 22.19). Deployment requires neither Docker nor a model key.
2. Run these commands at the repository root. Check the Worker name `bangent` and private bucket name `bangent-files` in [wrangler.jsonc](../wrangler.jsonc) first. If either belongs to another app, choose distinct names and adjust the bucket command. Do not overwrite an existing app or enable public bucket access.

```sh
bun install --frozen-lockfile
bun run cloud:test
bun x --no-install wrangler login
bun x --no-install wrangler whoami
bun x --no-install wrangler r2 bucket create bangent-files
bun run cloud:deploy
```

3. The first deployment registers four SQLite Durable Object classes and uploads Web assets. With no owner or setup token the site returns 503; there is no public signup. **New installation only:** generate and save a random setup token in your password manager (64 random hex characters recommended). Enter it at this interactive prompt. Never put secrets in command arguments, URLs, the workspace or a chat.

```sh
bun x --no-install wrangler secret put BANGENT_SETUP_TOKEN
```

4. Open the deployed HTTPS site. On `/setup`, enter an email address, a separate strong password (at least 16 characters) and the token. Creating the account signs you in and permanently closes setup. You can now run `bun x --no-install wrangler secret delete BANGENT_SETUP_TOKEN`. `/api/health` returns 503 before setup and `{"ok":true}` once an owner exists. It does not check models or devices.

**Upgrading an existing installation:** keep `BANGENT_OWNER_EMAIL` and `BANGENT_OWNER_PASSWORD`; no token is needed. This valid pair of Worker secrets takes precedence and replaces any owner created on the web. Removing the pair neither restores an earlier account nor reopens setup. A deployer can set the pair to recover access after losing a web password. Changing credentials invalidates existing logins; revoke devices separately.

## Connect a model in Web

With no models, signing in takes you to **Settings → Model providers**. Adding, testing, editing and removing providers requires no redeploy.

1. Enter a name, protocol, HTTPS Base URL and API key. Typical bases are `https://api.openai.com/v1` for OpenAI Responses or Chat Completions, `https://api.anthropic.com/v1` for Anthropic Messages and `https://generativelanguage.googleapis.com/v1beta` for Gemini. For a gateway, use its own base including any version prefix. Omit operation paths like `/responses` or `/chat/completions`, query parameters and secrets. Add custom headers such as `X-Tenant` if required. Authentication headers are set automatically.
2. **Fetch models** and pick the ones you want or enter one model ID per line. One installation supports up to 32 custom providers with up to 256 models and 12 custom headers each. **Test connection** sends a short request to the first model and may incur a charge. Neither action saves settings.
3. Save and start chatting. Choose a different **Default model** for new chats at any time. Leave a key or header value blank to keep it when editing. Changing the endpoint or protocol requires re-entry and affects future requests from existing chats on that provider. Add a separate provider to limit a change to new chats. Removing a provider preserves history and requires you to pick another model to continue affected chats.

Existing `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` and `GEMINI_API_KEY` bindings still work and are read-only in Web. Custom keys and header values are encrypted and excluded from project archives. Preserve the private R2 object `private/provider-key-v1` and exclude it from expiration rules. Android uses the same HTTPS origin and credentials. Manage providers, devices and storage in Web.

With multiple accounts, set the same `CLOUDFLARE_ACCOUNT_ID` before creating the bucket, deploying or changing secrets. For local work only, put test credentials and `BANGENT_PROVIDER=fake` in an ignored `.dev.vars` and run `bun run cloud:dev`. The fake model can invoke real tools. Never enable it on a public deployment or pair production nodes to a test instance.

### Adjust thinking and context per model

Expand **Model parameters** below **Settings → Default model**. Pick a model without changing the default. Match the context window (4,096–10,000,000 tokens) and maximum output to your provider, enable supported thinking levels and choose a default from that list. Save or restore defaults separately for each provider and model ID. New chats use the default level, existing chats keep a still-valid choice, and running turns finish with their original settings. The window affects automatic compaction; increasing it cannot raise an upstream limit. See [Runtime](runtime.md).

## Use environment variables across projects and devices

1. Upgrade `bangent-node` to 0.3.0 or later on each trusted compute device and restart it. Keep the pairing. Once variables are configured, automatic scheduling skips older clients. Choosing one explicitly blocks execution rather than changing devices or dropping variables.
2. Open **Settings → Global environment variables → Add variable**. For GitHub CLI, for example, enter `GH_TOKEN` and paste a dedicated, least-privilege token into the value field, never into chat or command text. Each execution environment needs `gh` installed and network access to GitHub. The default Docker image lacks `gh` and networking is off by default.
3. Switch projects or devices and run `gh api user --jq .login` in the terminal to check the account without printing the token. You can replace or remove a saved value, not read it back. Changes apply to the next new command, not to values already delivered.

**Commands in every project, their child processes and the assigned device can read plaintext values.** Trust the devices and code you run. Literal output masking cannot prevent file writes or deliberate disclosure. Up to 32 variables are supported, with single-line values of 1–4,096 bytes and some system names reserved. Computer encrypts them separately from project backups. Keep the private R2 object `private/command-key-v1`. The Worker's `GITHUB_TOKEN` for CI watches is never automatically forwarded. See the [node guide](node.md).

## Two-device acceptance test

While Pi works, normal sends steer the current task (`steer`). Alt+Enter on the web or the clock button on Android queues a message for after the task (`followUp`).

1. Leave all nodes off. Ask Pi to create `notes/hello.md`, edit a line and preview it on your phone. Read it from a new private chat in the same project.
2. In **Settings → Devices and storage**, generate a one-use code (10 minutes). [Install and start a node](node.md) on the first machine. Select it in the project and save. Ask Pi to run `cat notes/hello.md > result.txt; sleep 5; echo done` in the terminal. Close and reopen the page. Check the output and the committed `result.txt`.
3. Turn off the first device. Cloud files should still preview. Pair a second device, select it for the project and run `cat result.txt`. Test Stop with `sleep 90`. Changing devices affects new jobs, not live processes. If status is uncertain, inspect the original container and external effects before retrying.
4. In two private chats, try project defaults, the brief, inspecting and forgetting a memory source, attachments and reminders. Shared links expose only permitted text. Host `.pi` configuration, CLI plugins and the persistent root sandbox do not run on Workers. See [runtime behavior](runtime.md) for tools, schedules and recovery.

## Storage and capacity

- Pi and clients read the same committed manifest by project ID. A single renewable write lease fences each project. Nodes publish incremental file changes, deletions and executable flags at command completion, including nonzero exits. Mounts and volumes are not part of that commit. The last 20 revision summaries are not snapshots; use backups to recover content.
- **Home uses the existing private R2 bucket (`OBJECTS`) by default**, even for small files. The workspace Durable Object still holds paths and revisions. Upgrades copy existing small cloud files in the background. Do not set an expiration rule on `workspaces/`. R2 is live storage, not a backup.
- In other projects the workspace Durable Object stores files up to 256 KiB by content hash in SQLite. It reads existing Computer FS files in place. R2 holds larger files and attachments. Limit: 16 MiB per workspace file or archived chat record; 10 MiB per attachment upload. Model input accepts up to 20 attachments totaling 8,000,000 bytes. Cloud grep matches literal text in files up to 256 KiB with at most 100 hits. Use a node for larger searches. See [node limits](node.md) for caches, `.git`, links and paths.
- In project settings, move a file to an online contributed volume, to S3 or back to cloud storage. The destination is read back and verified by SHA-256 before switching. Identical content in the project shares a location; changed content defaults to cloud. A move is not a backup. Data stored only on an offline volume cannot be fetched from the cloud and may block checkout elsewhere. **Recall and back up files before revoking a device, renaming a volume or changing S3.** Devices contribute explicit quotas, not automatic access to other projects. Online and total quotas are not physical free space.
- Host commands have the local account’s access to files, credentials and networks. Selected directories refer to live data. Docker mounts them read-only and disables networking by default. Private volumes are per project and can live on a NAS mounted on the host. Back up directories, volumes, node state and caches independently; they are not in a project archive.

## Optional connections and costs

Add settings with `bun x --no-install wrangler secret put NAME`. Keep provider keys, tokens and storage credentials off nodes.

| Name | Purpose |
| --- | --- |
| `GITHUB_TOKEN` | Read-only access to selected repositories for PRs, checks, commit status and branch rules. A watch stops if it cannot verify required checks. |
| `BANGENT_NTFY_URL`, optional `BANGENT_NTFY_TOKEN` | Private `https://host/topic`. Generic notice after about 15 seconds for an unread result, without chat text. |
| `BANGENT_NOTIFY_URL` | Best-effort HTTPS webhook with chat ID, event and deduplication ID. |
| `BANGENT_S3_URL`, `BANGENT_S3_REGION`, `BANGENT_S3_KEY`, `BANGENT_S3_SECRET` | HTTPS bucket root (no credentials in URL, query or redirects) and SigV4 credentials. Scope read, write and delete to `bangent/` in this bucket. |
| `BANGENT_MEMORY_SUMMARIES` | `off` disables new model-generated notes, not existing memory or recent excerpts. Default: after about 90 seconds idle, at most 12 attempts per project per UTC day. |

The Workers Paid minimum is not a spending cap. Check estimated model use in Usage, project and attachment bytes in Devices and storage, and Worker CPU, Durable Objects requests/duration/SQLite operations and R2 storage/operations in Cloudflare. Set billing alerts. Model providers, external S3 and devices are separate. [Workers](https://developers.cloudflare.com/workers/platform/pricing/) · [Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/) · [R2](https://developers.cloudflare.com/r2/pricing/)

- **Chats:** Visible tabs keep live streams open. Hiding a tab closes its chat and list streams and pauses usage reads, not the run. On return the browser catches up from its cursor or reloads the view. Waiting for an answer does not poll. Schedules, notifications and active work can still wake the Worker.
- **Devices:** Idle connections use WebSocket hibernation. Jobs push output and completion. For long commands the Runtime checks the receipt every minute without waking Pi unless the command ended or the receipt disappeared. With an updated Worker, `bangent-node` 0.4.0+ can transfer only manifest changes between commands in the same project. Older nodes, reconnects and large changes use a full manifest. Starting with 0.6.0, a compatible pair also batches small file transfers (up to 128 files and 512 KiB per batch). Older pairs still transfer individual files, as do downloads from S3 and contributed volumes. Both paths verify file contents.

`bun run cloud:test` measures local SQLite reads and writes for 10,000 chats and 10,000 files, not your bill. The first upgrade builds indexes and counters. Cold chat loads, full manifests and content searches still depend on data size.

## Backup and restore

Only restore trusted archives you created. Keep them in private local storage outside repositories, projects and sync folders; they contain plaintext. Wait for an idle project, resolve open dialogs, bring cold storage online and pause schedules that might change it. Inject `BANGENT_URL` (HTTPS origin), `BANGENT_OWNER_EMAIL` and `BANGENT_OWNER_PASSWORD` into the process environment using a password manager. Use a new directory for each export.

```sh
bun run cloud:archive list
bun run cloud:archive backup ~/project-backup PROJECT_ID
bun run cloud:archive verify ~/project-backup
```

Provision a separate empty instance and model access, switch those environment variables to the destination and run:

```sh
bun run cloud:archive restore ~/project-backup Restored
```

Each export contains current files, chats, drafts, receipts, attachments, usage, brief, defaults, memory and runtime schedules. Restore keeps chat IDs, creates a new project and uses cloud storage. It does not restore sharing, paired devices, credentials, original placements or old file versions. Existing names or IDs are not overwritten. Restore is not a cross-object transaction. If interrupted, inspect and remove **only the newly created partial project**, wait for cleanup and retry. Check files, attachments and schedules before resuming; avoid duplicate reminders on old and new instances.

## Move from Compose

Back up and pause the existing instance. Copy `/data` and `/workspace` at the same point in time, including SQLite, attachments and Pi session directories. Substitute local copy locations below. The final argument is always the original absolute project path in the database.

```sh
BANGENT_DATA=/backup/data BANGENT_WORKSPACE_ROOT=/backup/workspace BANGENT_OLD_ROOT=/workspace \
  bun run cloud:archive legacy ~/legacy-project /workspace/my-project
bun run cloud:archive verify ~/legacy-project
bun run cloud:archive restore ~/legacy-project Migrated
```

This moves the active conversation branch, drafts, completed attachments, usage, project brief, defaults and ordinary files. No command replay, legacy schedules, plugins, logins or automatic memory. `.pi`, `.env*`, `.dev.vars*`, `.git`, links and common caches are excluded. Other files and chats may still contain secrets; inspect the source before exporting. Keep the original deployment if Pi files are outside the old root, the format is unsupported or records exceed limits. Do not delete old volumes before acceptance. To roll back, disable jobs on the new instance and restart the original Compose stack. The two do not sync.

## Upgrade and troubleshooting

**Rollback boundary:** After the first compact SQLite file write, use a Worker that reads both `local_blobs` and Computer FS (commit `1db35bb` or later). Drain active commands before downgrading. Earlier Workers cannot read new small project files. To use an older build, export with a compatible Worker and restore to a separate instance.

Back up, pause jobs and keep the previous commit and Worker version. With the same account, names and bindings, rerun `bun install --frozen-lockfile`, `bun run cloud:test` and `bun run cloud:deploy`. Do not reset migration tags, recreate the bucket or rename DO classes. Reinstall matching node versions without removing their state directories. Worker rollback does not rewind data; restore an archive in a separate instance for incompatible data changes. For 503 check owner secrets; for login conflicts reload and sign in; for missing nodes check outbound WSS, `bangent-node check`, mount selection and quota. Offline nodes do not prevent ordinary chat.
