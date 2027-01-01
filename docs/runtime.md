# Pi on Cloudflare Workers

English · [简体中文](runtime.zh-CN.md)

One `RuntimeDO` owns one chat in a single-owner deployment. It runs Pi Durable and stores Pi's conversation, pending work and Bangent state in its own SQLite database. A browser connection only observes the run. Closing it does not cancel a prompt or a job. The [Compose agent](architecture.md) still uses its own session files.

## Connect the gateway

Export `RuntimeDO` from [`packages/agent/cloud/index.ts`](../packages/agent/cloud/index.ts) through the Worker entry point. Register the class in a `new_sqlite_classes` migration, enable `nodejs_compat` and use a compatibility date that supports `fetch_redirect_error` (or enable the flag). See [the binding types](../packages/agent/cloud/contracts.ts) before changing a binding.

| Binding | Object name | Responsibility |
| --- | --- | --- |
| `RUNTIMES` | Exact session ID | Pi, history, drafts, receipts, dialogs, schedules and alarms |
| `COMPUTER` | `owner` | Session and project metadata, private context, attachment resolution, usage and digest sources |
| `WORKSPACES` | Project ID | Project-relative file reads, writes, edits and searches |
| `RELAY` | `owner` | Start, poll and stop jobs on an execution node |

The gateway authenticates the owner, enforces CSRF on writes and sets trusted reader headers. Never expose the object or its RPC methods directly to clients. Forward the original `/api/sessions/:id` path to `RUNTIMES.getByName(id).fetch(request)`. For authorized public links, use only `shared()`. Call `refresh()` after a share or archive change to stop active work and suspend alarms for follow-ups, or to re-arm them when the chat is private and active again.

Use [Web settings](cloudflare.md#connect-a-model-in-web) for OpenAI Responses, Chat Completions, Anthropic Messages or Gemini endpoints. `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` and `GEMINI_API_KEY` remain optional. Custom secrets are applied only to HTTPS headers; redirects are disabled.

### Model settings

The gateway selects a new chat's model and thinking level from `catalog(env, custom, overrides)`. `Computer.context(id)` returns `model`, `thinking` and `providerRevision`, never credentials. Change the revision for provider **or** model edits. On cold start or a revision change the runtime reads `{ revision, providers, overrides? }` through private `Computer.customProviders()` RPC. Running tool rounds keep their original configuration until idle. A removed model is not silently replaced: new submissions return `409 model-unavailable` until you select another model.

Each override applies to one exact `provider/id` key, including built-in models. For example, `{"lab/new/model":{"thinkingLevels":["off","low","high"],"thinkingLevel":"low","contextWindow":4096,"maxTokens":128}}` tunes model `new/model` on `lab` alone.

- `thinkingLevels` replaces the supported set. Use any nonempty subset of `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`; `["off"]` disables thinking. Pi keeps native wire mappings. Gemini maps an explicitly enabled `max` to `xhigh` when no native mapping exists.
- `thinkingLevel` can be set independently. Pi fits the default (otherwise `medium`) to the supported set. New chats and model switches use this default unless given a valid selection. Existing and restored chats keep valid choices; unsupported choices fall back to the current default.
- `contextWindow` drives Pi Durable's automatic compaction and the `contextUsage` field of `/stats` (active context, not lifetime tokens). For small windows the runtime scales compaction thresholds and request headroom down to support 4,096 tokens. `maxTokens` limits output, subject to available space and provider constraints. OpenAI Responses requires at least 16 output tokens.

`BANGENT_PROVIDER=fake` selects `fake/fake` for tests only. It can invoke real tools; do not enable it on a public deployment. Neither model keys nor `GITHUB_TOKEN` belong in the workspace or node environment.

## Run and reconnect

- Send a stable `requestId` with `/prompt` or `/bash`. Retry the same submission with the same ID. Pi commits the receipt with the input; a retry does not run it again. `/bash` returns `202` before the command finishes. The terminal result is a `bashExecution` message.
- Read the snapshot and its cursor, then subscribe to `/events` with `Last-Event-ID` or `cursor`. Replay is bounded and local to one isolate. After `bangent_reset`, fetch a new snapshot instead of retrying an old cursor. Use `/abort` to stop work. A parked question resumes through `/ui/:id` even after a cold start.
- The alarm reopens Pi by the persisted session name. The relay must make `start` idempotent by `jobId`, keep the latest output available through `status`, and allow repeated `stop` calls. An untraceable remote job is not evidence that the command had no effect. Inspect it before retrying.
- Attachments are resolved by attachment **and** session ID. A prompt accepts up to 20 files and 8,000,000 bytes in total: UTF-8 text or PNG, JPEG, GIF and WebP images.

Private project context is added to model requests, not to the daily digest. Only the first accepted ordinary `/prompt` that starts a run in an empty chat can return the internal `x-bangent-first-context` header. The gateway consumes that reference and owns the memory stream and `/memory-check`. Replays, edits, queued inputs and `/answer` do not trigger capture. A withheld list's `/original-reply` is available only to the owner on the current branch.

## Follow-ups

Follow-ups run from the chat alarm, not a client timer. The notice and the next schedule state are saved together. `workbench()` exposes waiting dialogs and recurring schedules. Use the current ID and version to pause, resume or cancel; reread on `409`.

- **Daily digest:** `Computer.digest(sessionId, since)` takes an exclusive Unix millisecond timestamp. Return at most three `{ id, title, excerpt, at }` rows, newest first, one latest successful assistant reply per **other** private chat in the same project. Computer must exclude shared, archived and deleted chats. Never supply the memory prompt, defaults or brief. The first window covers the previous 24 hours; subsequent windows start at the saved cursor. An empty result advances the cursor silently. A read failure retains the cursor. Without this RPC the runtime has no fallback source. Daily times use the requested IANA time zone.
- **GitHub:** set `GITHUB_TOKEN` as a read-only Worker secret for the intended repositories. `ci` reports one result. `ci_until_green` uses the [same required-check verifier as Compose](../packages/agent/src/follow-ups/required-checks.ts), via GitHub GraphQL and, when needed, a read-only branch lookup. Optional failures do not block a verified pass. A skipped or neutral required check is not a pass. Failure is reported once per head commit while monitoring continues. Missing permissions, incomplete rules, no required checks, a closed or merged PR, and expiry stop monitoring without claiming success. Polls are two minutes apart. Pausing does not extend the original 24-hour limit. No merge or rerun is performed.
- **Notifications:** `BANGENT_NOTIFY_URL` is an optional HTTPS endpoint. A best-effort POST carries `{ sessionId, event, id }` and `Idempotency-Key: <id>`, not message text. The chat is the record of delivery, not the webhook.

## Backup and verification

Use `backup()` when idle and `restore(data)` on a new, registered private session. Treat the archive as private: it includes history, drafts, receipts and schedules. `branch(entryId?)` omits schedules and receipts; with an entry ID the selected user message becomes the new draft. To migrate a Compose chat pass `{ jsonl, draft }` with the **contents** of the Pi file; an empty string is valid for a draft-only chat. Import follows the active branch and does not rerun prompts. `purge()` permanently deletes runtime storage and the alarm.

From the repository root with workspace dependencies installed, Bun 1.5+ and Node 22.19+:

```sh
bun run --cwd packages/agent check:cloud
bun run --cwd packages/agent test:cloud
bun test --timeout=120000 packages/agent packages/protocol
bun lint packages/agent/cloud
```

The cloud suite runs real Pi Durable, SQLite, alarms and isolate restarts in Miniflare/workerd. Model output, neighboring services and GitHub HTTP are fixtures; it needs no real keys or execution node. Separately verify the integrated gateway, provider credentials, GitHub repository permissions and relay on the target deployment.
