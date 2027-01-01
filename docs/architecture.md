# Architecture

English · [简体中文](architecture.zh-CN.md)

How bangent works today. Each section links the records that say why; [the decision index](decisions/README.md) lists them all. The rules every change keeps are in [`AGENTS.md`](../AGENTS.md#invariants).

## Personal computer on Cloudflare

```text
Web / Android → Worker → ComputerDO (owner, index, preferences, recall)
                                ↕
                        RuntimeDO per chat (Pi Durable)
                          │                     │
                 WorkspaceDO per project     RelayDO ← outbound WSS ← Node → Host / Docker
                          │                     │                       │
                   Computer FS / R2 / S3        └──── device volumes ─────┘
```

A project ID is independent of a host path. The viewer and Pi use the same committed manifest. Nodes cache a checkout, hold one renewable write lease per project and publish checked changes at job completion. One connected node can provide storage to a project running on another. There is no central service, and the relay never owns chat history. [Decision 0036](decisions/0036-personal-computer.md) · [Local authorization](decisions/0037-node-execution-mode.md) · [Deploy and migrate](cloudflare.md) · [Node](node.md) · [Terms](../GLOSSARY.md).

The rest of this page describes the separate, single-host installation.

## Three services

```
browser / Android ──► server ──► agent ──► sandbox
                      :3000      :3002     :49123
                      /data      /data     /workspace
                                 /workspace
```

| Service | Code | Owns |
| --- | --- | --- |
| `server` | `apps/web/server.ts`, `packages/server` | The only public port (loopback in Compose). Pages, auth, `/api` and SSE. It forwards a signed-in request to the agent with a service token and the owner's id. |
| `agent` | `packages/agent` | Pi, through its SDK. Sessions, projects, settings, attachments, usage, run recovery. |
| `sandbox` | `packages/sandbox` | Where Pi's tools act: commands, files, `grep`, `find`. Root through `sudo`. No `/data`, no model keys. |

A server restart only drops connections, and clients reconnect. While the agent is down, chat routes answer 503, but setup, sign-in and health stay up ([0022](decisions/0022-agent-service.md)). Without `BANGENT_SANDBOX_URL` (`bun dev`, the tests), tools act in the agent process, as the CLI's do ([0019](decisions/0019-tools-act-in-a-sandbox.md)).

## Pi in the agent

Each open session is one Pi `AgentSessionRuntime`, built the way the `pi` CLI builds one. Pi's own tools, extensions, skills, prompt templates, MCP servers and settings load as they would in that directory ([0013](decisions/0013-pi-in-the-server.md)). Every hosted session also loads the `bangent` extension, whose tool drives the platform through the public API ([0021](decisions/0021-platform-client.md), [usage](platform-client.md)).

Pi's tools keep their definitions; only their operations cross to the sandbox. `bash` and `!` go to `/exec`, file tools to `/fs`, and `grep` and `find` to `/tool` ([0019](decisions/0019-tools-act-in-a-sandbox.md)). Every project, `platform` included, goes through the same path ([0025](decisions/0025-the-platform-project-runs-commands.md)).

## Sessions and runs

- **A session** is one database row (owner, title, draft, project, Pi session file) plus Pi's session file. The file is the conversation; bangent stores no message ([0013](decisions/0013-pi-in-the-server.md)).
- **Deleting a session** hides it at once and keeps its file for 30 seconds, while `restore` can bring it back; then the agent removes it ([0035](decisions/0035-deleting-a-session-can-be-undone.md)).
- **A live session** opens when a session is opened or sent to. It closes after 10 minutes with nobody watching and nothing running.
- **A run** goes on whether or not a client is connected; only Stop ends it.
  - When the agent shuts down, it leaves running runs alone. Each sandbox command is a job that outlives its request.
  - The next agent start finds runs still marked in flight. It reattaches to their jobs, gives every unanswered tool call a result, and lets Pi continue ([0020](decisions/0020-runs-survive-a-deploy.md)).
- **A submission** (a prompt or a `!` command) carries a request id. The session file records each one Pi takes, so a repeated id is answered, not run again, even after an idle close or a restart. Clients may resend with the same id until they get an answer ([0030](decisions/0030-a-prompt-is-idempotent.md), [0031](decisions/0031-a-receipt-is-kept-in-the-session-file.md)).

## The wire

`packages/protocol` holds the contract: paths, request and answer types, error codes, the cursor format. It also holds `applyRecord`, the one reducer that folds Pi's records into a session view, and the agent and the web client both run it ([0012](decisions/0012-packages.md), [0013](decisions/0013-pi-in-the-server.md)).

- `GET /api/sessions/:id` answers the view and a cursor `<epoch>:<seq>`. `GET /api/sessions/:id/events` streams the records after `Last-Event-ID` as SSE. The agent keeps the last 5,000 records of each live session; a cursor it cannot continue gets `bangent_reset`, and the client reads the view again.
- Pi's records go out as `pi --mode rpc` writes them, beside bangent's own `bangent_*` records. Extension dialogs use RPC's `extension_ui_request`.
- A transcript arrives a page at a time: the snapshot holds the newest 32 KB, read while a fresh page checks who is signed in ([0033](decisions/0033-the-first-screen-is-one-small-page.md)); `GET /api/sessions/:id/history` reads the page before a cursor (`?before=`) or from one (`?after=`). Both clients show one window of it and read the next page as the reader nears either end ([0032](decisions/0032-the-transcript-is-one-window.md), [0034](decisions/0034-android-pages-the-same-window.md)).
- The session list is read a page at a time, newest first, with a row cursor. Its stream sends `ready`, then `upsert` and `remove` only ([0029](decisions/0029-session-list-pages.md)).
- Read-only answers carry an `ETag` and revalidate ([0023](decisions/0023-read-revalidation.md)).
- An attachment is uploaded in chunks of at most 1 MB and resumes from the server's offset ([0015](decisions/0015-resumable-attachments.md)).

### Editable replies

**Read.** Send `compact=1&openui=2` (SDK: `{ compact: true, openUI: 2 }`) once per snapshot, history page (either direction) and SSE GET, including reconnects. This accepts v2 and legacy v1; `openui=1` (`openUI: true`) accepts v1 only. Compact reads default to text. Missing, repeated or unknown flags don't enable v2. `trace=summary` takes precedence; exports omit the flag. These are display capabilities, not permissions. Only the signed-in owner's cookie session can read v2 data or change an answer, not shared links or bearer keys. Writes require same-origin and CSRF checks.

**Final delivery.** On an active RPC request the agent offers `bangent_reply` only in the provider's cloned context. It is not an executable Pi or sandbox tool. The provider can finish with one native call: `{kind: "view", text, program}` for a local display and a standalone text alternative, `{kind: "replace", text, program}` for a proposed change, or `{kind: "source", text}` for a complete literal example. The agent checks the outgoing declaration and the completed call from this response. It withholds the argument stream. Earlier prose may already have streamed as ordinary text; it grants no authority and the final answer replaces it. Text after the call begins, other calls in the same batch or a malformed delivery invalidate the display without a repair request. Pi replaces the call before tool execution or persistence. Stop remains an abort; a provider error or truncated delivery is a terminal error, not a successful answer.

The existing exact per-run envelope remains readable. For new replies, the agent briefly holds a possible opening fence with the first code line, and a possible introductory line (up to 64 UTF-16 units). A short one-line answer can appear at completion; a longer answer can start streaming before the agent sees a program. A matching program prefix pauses the remainder until finalization. Stop doesn't release a pending opening or program. This check never grants display rights.

**Withheld original.** Without an authorized delivery, a new reply consisting of one validated inline `Collection` program is ambiguous, even if the user asked for code. Accept bare assignments or one complete fence, optionally preceded by one short introductory line within the same 64-unit bound. Do not extract a program from a tutorial, a string or multiple code blocks. Don't infer intent. Only the notice “The list wasn’t displayed. You can enter one item per line.” becomes the answer. This is not a delivered editor. Explicit `source` replies and ordinary examples remain complete; don't reclassify saved history.

Only a signed-in owner's collection-capable reader gets `originalReplyId`. On explicit request use `sessions.originalReply(sessionId, originalReplyId)` (`POST /api/sessions/:id/original-reply` with `{ originalReplyId }`, same-origin and CSRF required, no caching). Display and copy `{ text }` verbatim as inert text, including the introduction, fences and whitespace. Never render it as Markdown or use it as a reply. Pi stores it separately as a private non-message entry. It must belong to a visible reply on the current branch; the conversation, shared pages, search, exports and later model inputs don't include it.

A private clone retaining the reply and its private entry is an independent copy for the owner. Removing the original session does not revoke that copy. Shared readers see only the notice in their own Web language, never the reference or original. Ordinary replies are not translated.

**Current answer.** A completed assistant message may include `bangentView: { version: 2, program, id? }` or `bangentProposal`. Render only a [validated view](../packages/protocol/src/view-program.ts); otherwise keep the text. Legacy controls and views without an `id` are local only. Never submit from history. Use the current Pi branch's `view.currentAnswer` in the snapshot; SSE `bangent_answer` replaces it with `currentAnswer` or clears it with `null`. Its `values` override the program defaults by field `name`. A `proposal` is not an applied value.

**Collections.** A reader that supports ordered, checkable rows also sends `collections=1` once on each v2 read (`createClient({ collections: true })`). Otherwise a collection is text only and its SSE update clears any earlier current answer. If `interactiveUnavailable: true` accompanies a reply, keep the text and tell the reader the editor is unavailable and they can reply in text. No signal means no inference about the intended format.

`$items = []` bound to `Collection($items, "Label")` starts empty. Only one such field per view; use it only with a matching current answer. Send the whole ordered field as `[{ text, checked }]` with up to 24 rows. Omit blank rows and local keys; trim each text, validate it as a single line of 1–160 UTF-16 units, and keep duplicates and boolean check states. Never silently drop invalid nonempty rows. Sending `[]` clears a previously submitted collection; the initial empty value isn't a change. Collection views are manually edited, not replacement proposals. The preview, Pi user message and later current facts use the same `☐` / `☑` lines or an explicit zero count.

**Keep tasks separate.** Pi checks for an explicit whole view, not a change of topic. A new view can replace an unconfirmed answer. After a confirmed change, a different whole view is local only, or text only if field labels overlap or validation fails. This detaches the old answer: the owner keeps confirmed values and any available undo, but pending proposals expire. Pi stops injecting those values as current facts and binding proposals to that answer until the owner sends another edit or uses undo. Plain text and exact replays of the confirmed view don’t detach it.

**Send edits.** Keep changes out of the synced draft. On explicit send, `POST /api/sessions/:id/prompt` with `requestId`, `text` (ordinary input only, possibly empty), optional `attachments`, `answerEdit: { id, revision, changes: [{ name, value }] }` and `behavior: 'answerEdit'` together. The SDK's `sessions.prompt` sets this mode itself. No commands or queueing. Preview with [`answerEditText`](../packages/protocol/src/current-answer.ts); don't send an empty result. Pi appends the readable changes to the input and returns `{ disposition: 'started' }` once recorded.

**Draft cleanup.** Only for `answerEdit`, `draftBase` can identify the sender's last restored or successfully saved ordinary draft: lowercase SHA-256 hex of its exact UTF-8 text, including whitespace and visible file references. Omit if unknown. Never include the preview or attachments. Reuse it on retry. First acceptance clears only a matching draft; without the digest the server retains the earlier same-text check. The digest does not enter Pi's messages.

**Apply or undo.** After confirmation, `POST /api/sessions/:id/answer` (SDK: `sessions.changeAnswer`) with `id`, `revision`, `requestId` and either `action: 'accept'` with `proposalId` or `action: 'undo'` with `undoId`. Use the current reference, never a replacement value. Both append a readable entry and return `{ currentAnswer }` without a model run. Undo restores only the previous value of that field; a later manual change to it retires that undo.

For both writes, use the current answer's `id` and `revision` and a fresh `requestId` per operation. Reuse it only for an identical retry. On rejection or an unsupported server, keep unsent changes; never retry as text alone. On `409` (e.g. busy or stale), reread the current answer and review again.

## Configuration

- `BANGENT_PROVIDER` is `fake` or `pi`. Unset, it is `fake`; the deploy template sets `pi`. `fake` runs the real Pi on a loopback stub model, so the tools, sessions and extensions are exercised without a key ([0004](decisions/0004-local-provider.md), [0013](decisions/0013-pi-in-the-server.md)).
- Pi's agent directory is the `platform` project, `<workspace root>/platform`, unless `PI_CODING_AGENT_DIR` names another. `settings.json` there names the default model, and `models.json` adds custom providers and models. The Settings page edits those files, and so can a session in that project ([0008](decisions/0008-pi-agent-config.md), [0014](decisions/0014-platform-project.md)).
- Keys live in the agent service's environment, which Pi reads as the CLI reads a shell's. A built-in provider needs only its standard variable; `models.json` refers to any other key as `$NAME`. Anything stored in the workspace is visible to sandbox commands ([0025](decisions/0025-the-platform-project-runs-commands.md), [model configuration](local-auth.md)).

## Accounts and access

- **One owner.** While no account exists, the first visit to `/setup` makes it and closes registration ([0007](decisions/0007-owner-account.md), [0011](decisions/0011-first-visit-signup.md)).
- **Browser and Android** sign in with a cookie session. Every write is checked for same-origin and carries a CSRF token.
- **Bearer keys.** The `bangent` extension uses the owner's bearer key. Each sandbox command gets a key that only reaches its own chat ([0021](decisions/0021-platform-client.md), [0022](decisions/0022-agent-service.md)).
- **Shared sessions.** A shared session is readable at `/api/shared/sessions/:id` without signing in.
- **Project files.** Before the first prompt, the owner can use `GET /api/projects/:projectId/files` (`dir` or `q`) and `GET /api/projects/:projectId/preview` (`path`). The agent resolves the project directory without a session or Pi. Shared links and chat-scoped keys do not grant access. Recent edits and their source chats stay on the session route.

## Storage

| Where | What | Who mounts it |
| --- | --- | --- |
| `/data` | SQLite in WAL mode (accounts, the session index, uploads, usage) and attachment bytes | server, agent |
| `/workspace` | One project per top-level directory; `platform` holds Pi's configuration and session files | agent, sandbox |
| `sandbox-*` volumes | The sandbox's `/usr`, `/etc`, `/var`, `/opt`, `/home`, `/root`: what the agent installed and logged into | sandbox |

Migrations are forward-only SQL in `packages/internal/src/db/migrations`, tracked by `PRAGMA user_version`. Usage rows outlive their sessions ([0028](decisions/0028-usage-is-recorded.md)). The sandbox drifts from its image as the agent works; removing its volumes resets it. The image carries only what the product needs ([0018](decisions/0018-the-image-is-the-runtime.md), [0020](decisions/0020-runs-survive-a-deploy.md)). Backups and upgrades are in the [README](../README.md#data-and-upgrades).

## Code

```
apps/web ──► packages/sdk ──► packages/protocol
apps/web/server.ts ──► packages/server ──► packages/internal, packages/protocol
packages/agent ──► packages/internal, packages/protocol, packages/sandbox (client),
                   packages/pi-extension-bangent
apps/android       speaks the same HTTP and SSE API
```

- `packages/protocol` and `packages/sdk` import only each other at run time, so any JavaScript runtime can load them.
- Runtime code uses Bun's APIs over `node:` builtins. `scripts/check-server-boundary.ts` enforces both rules ([0024](decisions/0024-bun-over-node-builtins.md)).
- `packages/internal` holds what the server and the agent share: the database, HTTP helpers, the agent link and the platform keys.
- Pages use widgets only through `packages/ui`, which wraps UI SDK once ([0026](decisions/0026-ui-sdk-owns-every-widget.md)). Styles are StyleX on the shared tokens; page rules are in [DESIGN.md](../DESIGN.md#page-rules).
- Both clients send a submission by the same rules: resend with the same request id until an answer, a refusal or a receipt. `packages/sdk/src/delivery.ts` and `apps/android/.../data/Delivery.kt` implement them, and `packages/sdk/test/delivery-scenarios.json` is the contract both test suites replay ([0031](decisions/0031-a-receipt-is-kept-in-the-session-file.md)).
- The stack and the layers it rules out are in [0001](decisions/0001-stack.md).
