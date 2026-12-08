# 0013 — Pi in the server, composed as the CLI composes it

Date: 2026-11-29
Status: accepted; amended by 0015 (chunked attachments), 0019 (tools act in a sandbox), 0020 (runs survive a restart), 0021 (the `bangent` tool) and 0022 (Pi runs in the private agent service)
Supersedes: 0002 (chat wire), 0003 (snapshot packs), 0010 (chat layers), the per-session workspace of 0004, the environment and tool parts of 0008 and 0009, the local-first amendment's executor and approval items in 0001, and `docs/design/runtime.md`.

## Context

bangent is a "half cloud" agent: one owner, one VPS (0005), a phone in hand. The owner wants the Pi they know from the terminal, with its extensions, the way the Codex app is the Codex CLI with a window; and a service in the spirit of Pi Durable: the process holds no state that matters, the platform supplies Pi's configuration, and a restart loses no conversation.

What ran instead was a second execution layer around Pi. Pi's built-in tools, extensions and MCP were off; four replacement tools went to the server over a Unix-socket bridge; `bash` took an argv with no shell, and anything past `cat`/`ls`/`grep` waited for approval. Every command ran in a user and mount namespace over an overlay of the project (0010), behind a checkpoint before and after (0003), on an executor with CPU and memory limits nobody set. Pi had a private `HOME`, an allowlisted environment and its own agent directory. That was about 6,100 of the server's 10,200 lines. It ran only on Linux with unprivileged user namespaces, needed `seccomp=unconfined` and `apparmor=unconfined` in Docker, and had no route to its checkpoints. The browser owned the transcript (AI SDK `useChat`): it sent every message back, saved its own copy, and a dropped POST stream stopped the run, so a phone locking stopped the agent.

## Decision

- **Pi through its SDK, in the server.** bangent does not run the `pi` CLI. Each session in use is one `AgentSessionRuntime` of `@earendil-works/pi-coding-agent` in the server process (`packages/server/src/pi/runtime.ts`), composed as `main()` composes it for the CLI: `SettingsManager` and `createAgentSessionServices` on the agent directory and the project, the CLI's built-in `codemode`, `tool_search` and MCP extensions, `enabledModels` as the model scope, the default tools. Pi's extensions, skills, prompt templates, context files, MCP servers and settings load as they would for `pi` in that directory, so a Pi extension works unchanged. Pi's `/llama` model manager is the one built-in the SDK does not export.
- **Platform configuration.** The agent directory is the platform's, not the server user's `~/.pi/agent`: `PI_CODING_AGENT_DIR` when the deployment names one, else the `platform` project under the workspace root (`/workspace/platform` in the container, ADR 0014). It holds `models.json`, `settings.json`, `auth.json`, extensions, skills, prompts, `trust.json` and the session files. Pi also reads the server's environment, as the CLI reads a shell's: a provider variable set for the server counts.
- **The process is stateless.** Everything a session is lives in its Pi session file and one database row. A server restart ends every open session (as quitting the CLI does: a running answer or command stops); the next look opens it again from its file.
- **Isolation is the environment.** Pi does not ask before a tool call (`pi docs/security.md`). bangent adds no approval and no sandbox: on a VPS the container is the boundary, on a laptop it is the CLI's. An owner who wants approvals installs an extension that asks (`examples/extensions/permission-gate.ts`); bangent renders its dialog. The compose file drops `seccomp=unconfined` and `apparmor=unconfined`.
- **Projects.** The workspace root (`BANGENT_WORKSPACE_ROOT`, `/workspace` in the container) and each directory directly in it, one clone per project. A session works in one of them for its life.
- **The conversation is Pi's.** A bangent session is a row: owner, title, draft, directory and Pi session file. The server stores no message. Deleting a session deletes its Pi session file, as the CLI's session picker does.
- **Live sessions.** A session's runtime opens when the session is opened or sent to, and is disposed after `BANGENT_PI_IDLE_MS` (10 minutes) with nobody watching and nothing running: answering, a `!` command, compaction or an open dialog. An open runtime does not read its files again (ADR 0008, measured), so an idle one whose agent-directory configuration, context files or project `.pi/` changed is opened again on the same session file before it is used.
- **A run belongs to Pi.** It goes on whether or not a client is connected; only Stop (`abort`) or a server restart ends it.
- **The wire is Pi's records.** Each session event goes out as `pi --mode rpc` would write it (the delta without its partial message, taken when it happens), and extension UI as RPC's `extension_ui_request`. The server folds every record into a `SessionView` with one pure reducer, `applyRecord` in `@bangent/protocol`, which the browser runs too. It numbers the records and keeps the last 5,000 of each live session.
  - `GET /api/sessions/:id` answers the view and the cursor `<epoch>:<seq>`; `epoch` names the open runtime.
  - `GET /api/sessions/:id/events` streams the records after `Last-Event-ID` as SSE. A cursor of another process, or one older than the buffer, gets `bangent_reset`, and the client starts again from the view.
  - bangent adds `bangent_*` records: the runtime's status, Pi's messages read again (after a `!` command, a compaction, a fork), model and thinking level, a dialog closed, a `!` command started and ended, the session moved, an error, reset.
  - Commands are routes: `prompt` (`steer` while Pi answers, as Enter does in the CLI; `followUp` with Alt+Enter), `bash` (`!` and `!!`), `abort`, `model`, `thinking`, `models`, `commands`, `compact`, `fork-points`, `fork`, `clone`, `ui/:requestId`, `trust`, `draft`.
- **Extension UI.** bangent binds an `ExtensionUIContext` (`packages/server/src/pi/ui.ts`) that offers what RPC mode offers. `select`, `confirm`, `input` and `editor` appear inline above the composer, one at a time, and are answered at `POST /api/sessions/:id/ui/:requestId`; a dialog that times out, is aborted or outlives its session closes for every client. `notify`, `setStatus`, `setWidget` with lines and `set_editor_text` render; `setTitle` is ignored; terminal components (`custom`, footers, headers, raw input) are not available, as in RPC mode. `ctx.shutdown()` closes the session once Pi is idle.
- **Project trust.** Decided as the CLI decides: the decision saved in `trust.json`, else trusted when the folder has nothing trust-gated, else `defaultProjectTrust`. While that setting is `ask`, bangent asks before it opens a session in such a folder with no saved decision, with the CLI's choices (this folder, its parent, neither), and saves the answer with Pi's own `ProjectTrustStore`.
- **Attachments.** An image goes to Pi as an image; any other file as its path in the prompt, which Pi's `read` opens.
- **Fake.** `BANGENT_PROVIDER=fake` runs the same Pi on a loopback OpenAI-compatible stub (`packages/server/src/fake`), registered by an extension and set as every session's model, as `-e … --provider fake --model fake-1` would. Pi, its tools, sessions and extensions are real, so the UI, the browser tests and the integration tests exercise them.
- **Removed.** `packages/server/src/{executor,runtime,workspace,layer,chat}`, the tool bridge and approvals, the changes API and panel, the run store, and the AI SDK on both sides. Pi no longer needs Node; the image keeps Node and npm for what Pi starts (Pi packages, MCP servers through npx). Migration 0008 drops `runs` and `events` and the `messages` and `model` columns. Sessions from before are adopted at start: each keeps its Pi session file and the folder it ran in; changes never applied from a layer stay under `<data>/layers` and the log says so.

## Measured

2026-11-29, Debian 13, Linux 6.12, Bun 1.4.5, Pi 1.6.1 on the stub model:

- In process, opening a session to ready: median 20 ms, at most 27 ms, over 10 opens; each open, idle session adds about 1 MB of resident memory (`process.memoryUsage().rss` after `Bun.gc(true)`), on a server of about 100 MB with Pi loaded. The `--mode rpc` process it replaces took 0.50–0.66 s and 124–156 MB.
- A Pi extension file in the agent directory loads under Bun and its command's `select` dialog round-trips through the page; `bash` runs in the project directory.
- A new session's file is written only with its first message.
- With no models file, Pi in the server lists Anthropic's models when `ANTHROPIC_AUTH_TOKEN` is set in its environment, as the CLI does in that shell; the tests start from an environment with no provider variables and an empty `HOME` (`packages/server/test/preload.ts`).
- `bun run test`: 108 tests across 14 files in 36 s, then the import boundary check. `bun run test:e2e`: 20 tests with Chromium against the built app.

## Consequences

- The agent can do what the owner can in that environment, network included. Run it in the container on a VPS; on a laptop it is as safe as the CLI.
- macOS works, and the container needs no loosened confinement: nothing uses namespaces.
- Sessions are cheap (about 1 MB each). Pi shares the server's process: an extension that blocks the event loop stalls the API, and one that crashes the process takes the server down until Docker restarts it; Pi reports an extension's thrown errors, and bangent shows them. Every Pi upgrade is a server upgrade.
- A run does not survive a restart, as in the CLI. Recovery is the session file: it keeps every finished message, the session opens again from it, and the owner continues. bangent does not resume a cut run.
- Two sessions in one project share its working tree, as two CLIs would. Separate work goes in separate projects: clones or worktrees.
- No per-command rewind. Git is the undo, as in the CLI.
- A key in the server's environment reaches Pi, as it would in a shell. Settings writes `models.json` in the platform's agent directory.
- Extensions in `process.cwd()` terms see the server's directory, not the project's; Pi's own tools and `ctx.cwd` see the project.
- Rolling back is reverting this change and restoring `/data` from before the upgrade: migration 0008 drops the old transcript copies, which nothing reads any more.
