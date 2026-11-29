# 0013 — Pi as the CLI runs it

Date: 2026-11-29
Status: accepted
Supersedes: 0002 (chat wire), 0003 (snapshot packs), 0010 (chat layers), the per-session workspace of 0004, the environment and tool parts of 0008 and 0009, the local-first amendment's executor and approval items in 0001, and `docs/design/runtime.md`.

## Context

bangent is a "half cloud" agent: one owner, one VPS (0005), a phone in hand. The owner wants the Pi they know from the terminal, the way the Codex app is the Codex CLI with a window.

What ran instead was a second execution layer around Pi. Pi's built-in tools, extensions and MCP were off; four replacement tools went to the server over a Unix-socket bridge; `bash` took an argv with no shell, and anything past `cat`/`ls`/`grep` waited for approval. Every command ran in a user and mount namespace over an overlay of the project (0010), behind a checkpoint before and after (0003), on an executor with CPU and memory limits nobody set. Pi had a private `HOME`, an allowlisted environment and its own agent directory. That was about 6,100 of the server's 10,200 lines. It ran only on Linux with unprivileged user namespaces, needed `seccomp=unconfined` and `apparmor=unconfined` in Docker, and had no route to its checkpoints. The browser owned the transcript (AI SDK `useChat`): it sent every message back, saved its own copy, and a dropped POST stream stopped the run, so a phone locking stopped the agent.

## Decision

- **Pi as the CLI runs it.** Each session in use is one `node <pi> --mode rpc` process in the session's project directory, as the server's user, with the server's environment and Pi's own agent directory: `PI_CODING_AGENT_DIR`, else `~/.pi/agent`, as the CLI finds it (`/data/agent` in the container). Every built-in tool, extension, skill, prompt template, MCP server and context file Pi would load in a terminal there, it loads. bangent passes `--session <file>` and nothing else; `BANGENT_PROVIDER=fake` adds the local stub model (below).
- **Isolation is the environment.** Pi does not ask before a tool call (`pi docs/security.md`). bangent adds no approval and no sandbox: on a VPS the container is the boundary, on a laptop it is the CLI's. An owner who wants approvals installs an extension that asks (`examples/extensions/permission-gate.ts`); bangent renders its dialog. The compose file drops `seccomp=unconfined` and `apparmor=unconfined`.
- **Projects.** The workspace root (`BANGENT_WORKSPACE_ROOT`, `/workspace` in the container) and each directory directly in it, one clone per project. A session works in one of them for its life.
- **The conversation is Pi's.** A bangent session is a row: owner, title, draft, directory and Pi session file. The server stores no message. Deleting a session deletes its Pi session file, as the CLI's session picker does.
- **Live sessions.** A session's Pi starts when the session is opened or sent to, and closes after `BANGENT_PI_IDLE_MS` (10 minutes) with nobody watching and nothing running: answering, a `!` command, compaction or an open dialog. A running Pi does not read its files again (ADR 0008, measured), so an idle Pi whose agent-directory configuration, context files or project `.pi/` changed is started again on the same session file before it is used.
- **A run belongs to Pi.** It goes on whether or not a client is connected; only Stop (`abort`) ends it. A server restart ends every Pi (stdin closed, Pi's orderly shutdown); the next look resumes the session from its file.
- **The wire is Pi's records.** The server folds every record Pi writes into a `SessionView` with one pure reducer, `applyRecord` in `@bangent/protocol`, which the browser runs too. It numbers the records and keeps the last 5,000 of each live session.
  - `GET /api/sessions/:id` answers the view and the cursor `<epoch>:<seq>`; `epoch` names the Pi process.
  - `GET /api/sessions/:id/events` streams the records after `Last-Event-ID` as SSE. A cursor of another process, or one older than the buffer, gets `bangent_reset`, and the client starts again from the view.
  - bangent adds `bangent_*` records: the process's status, Pi's messages read again (after a `!` command, a compaction, a fork), model and thinking level, a dialog closed, a `!` command started and ended, the session moved, an error, reset.
  - Commands are routes: `prompt` (`steer` while Pi answers, as Enter does in the CLI; `followUp` with Alt+Enter), `bash` (`!` and `!!`), `abort`, `model`, `thinking`, `models`, `commands`, `compact`, `fork-points`, `fork`, `clone`, `ui/:requestId`, `trust`, `draft`.
- **Extension UI.** `select`, `confirm`, `input` and `editor` appear inline above the composer, one at a time, and are answered at `POST /api/sessions/:id/ui/:requestId`; `notify`, `setStatus`, `setWidget` and `set_editor_text` render; `setTitle` is ignored. Pi answers a timed dialog itself; the server closes it for clients at the same moment.
- **Project trust.** RPC mode cannot ask: measured, a `project_trust` handler gets `hasUI: false` at startup. Before bangent starts Pi in a folder with trust-gated resources and no saved decision, while `defaultProjectTrust` is `ask`, it asks with the CLI's choices (this folder, its parent, neither) and saves the answer with Pi's own `ProjectTrustStore` in `trust.json`.
- **Attachments.** An image goes to Pi as an image; any other file as its path in the prompt, which Pi's `read` opens.
- **Fake.** `BANGENT_PROVIDER=fake` runs the same Pi, `--offline`, on a loopback OpenAI-compatible stub (`packages/server/src/fake`). Pi, its tools, sessions and extensions are real, so the UI, the browser tests and the integration tests exercise them.
- **Removed.** `packages/server/src/{executor,runtime,workspace,layer,chat}`, the tool bridge and approvals, the changes API and panel, the run store, and the AI SDK on both sides. Migration 0008 drops `runs` and `events` and the `messages` and `model` columns. Sessions from before are adopted at start: each keeps its Pi session file and the folder it ran in; changes never applied from a layer stay under `<data>/layers` and the log says so.

## Measured

2026-11-29, Debian 13, Linux 6.12, Pi 1.6.1 on the stub model:

- `--mode rpc` to the `get_state` answer: 0.50–0.66 s. Resident memory of one Pi: 124–156 MB (`ps -o rss`).
- A new session's file is written only with its first message; `--session <path>` of a file that does not exist starts a new session that Pi writes there.
- The RPC `bash` command emits `bash_execution_update` records and its response, no message records; `get_messages` then includes the `bashExecution` message.
- `bun run test`: 108 tests across 14 files, then the import boundary check. `bun run test:e2e`: 20 tests with Chromium against the built app.

## Consequences

- The agent can do what the owner can in that environment, network included. Run it in the container on a VPS; on a laptop it is as safe as the CLI.
- macOS works, and the container needs no loosened confinement: nothing uses namespaces.
- About 150 MB per session in use; the idle timeout bounds it.
- Two sessions in one project share its working tree, as two CLIs would. Separate work goes in separate projects: clones or worktrees.
- No per-command rewind. Git is the undo, as in the CLI.
- A key in the server's environment reaches Pi, as it would in a shell. Settings still writes `models.json`.
- A local server now shares `~/.pi/agent` with the owner's `pi`: logins, extensions, sessions and trust decisions are one set.
- Rolling back is reverting this change and restoring `/data` from before the upgrade: migration 0008 drops the old transcript copies, which nothing reads any more.
