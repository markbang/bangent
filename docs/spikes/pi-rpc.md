# Spike: Pi RPC integration

Date: 2026-11-27. Pi `@earendil-works/pi-coding-agent@1.6.1` (exact devDependency), Node v24.22.3, Bun 1.4.5, Linux, strace 6.13.

Every claim below cites a captured record as `file:seq`, which means the line with that `seq` in `docs/spikes/pi-rpc/<file>.jsonl`. A claim without a record cites the bundled docs (`node_modules/@earendil-works/pi-coding-agent/docs/…`) or repo code by path and line.

## How it was measured

```sh
bun install                                   # installs the pinned 1.6.1
bun scripts/pi-rpc-capture.ts                 # all scenarios, about 60 s
bun scripts/pi-rpc-capture.ts write executor  # selected scenarios
```

`scripts/pi-rpc-capture.ts` does the following for each scenario:

1. Starts a deterministic OpenAI-compatible provider on `127.0.0.1:<random>`.
2. Creates a fresh sandbox (`$TMPDIR/pi-rpc-spike-*/{home,workspace,host-workspace,data,tmp}`).
3. Launches `node node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js --mode rpc -e scripts/fixtures/pi-rpc/fake-provider.ts --provider fake --model fake-1 …` with `cwd=<sandbox>/workspace`.
4. Drives the scenario over stdin, then deletes the sandbox and stops the provider and bridge servers.

The `executor` scenario is the exception: it starts Pi through the repo's real `LocalExecutor` (`apps/web/server/executor`, imported unmodified).

Pi's environment is built from scratch: `PATH`, `HOME=<sandbox>/home`, `TMPDIR`, `LANG`, `PI_OFFLINE=1`, `PI_SKIP_VERSION_CHECK=1`, `PI_TELEMETRY=0`, plus the fake provider URL and the bridge socket path. Under the Executor, every inherited variable is set to `null` before these are applied. No API key can reach Pi. The provider is registered by an extension (`fake-provider.ts`), so HOME starts empty. Its `apiKey` is the literal `local-fake-not-a-secret`.

The fake provider picks its reply from markers in the newest message:

| Marker | Reply |
|---|---|
| `[[bash: CMD]]` | A `bash` tool call |
| `[[write: PATH\|TEXT]]` | A `write` tool call |
| `[[http:500]]` | An HTTP 500 |
| `[[slow]]` | 60 deltas, 100 ms apart |
| A tool result | `Tool said: …` |

Each line of a capture is `{"seq","ms","dir","raw"}`, where `ms` counts from scenario start:

| `dir` | Content |
|---|---|
| `out` | One Pi stdout record, unmodified. `jq -c 'select(.dir=="out").raw'` reproduces the stdout stream. |
| `in` | The exact command written to stdin. |
| `stderr` | One Pi stderr line. |
| `provider` | What the fake provider received: tool names, roles and text. The system prompt and headers are not recorded. |
| `harness` | Something the script did or checked outside the protocol: kill, side-effect file, bridge call, Executor result, strace summary. |

The script replaces sandbox paths with `<sandbox>` and the repo path with `<repo>`.

Determinism: I ran `stream` twice. The `dir`/`type` sequences were identical. The content was identical once timestamps, UUIDs, ports and durations were masked. A full rerun of all scenarios kept every `seq` cited below.

| Capture | Scenario |
|---|---|
| `stream.jsonl` | Q1, Q2a: text, built-in `bash` with a side effect, provider HTTP 500 |
| `write.jsonl` | Q2a: built-in `write` with a side effect |
| `delegate.jsonl` | Q2b: `--no-builtin-tools` plus a `bash` override that delegates over a Unix socket |
| `approval.jsonl` | Q2c: built-in `bash` gated by an extension `tool_call` hook; the host denies it over extension UI |
| `executor.jsonl` | Option 1 and option 3 feasibility: Pi under the real `LocalExecutor` |
| `abort.jsonl` | Q3a: `abort` during text streaming, then during a running `bash` |
| `crash-resume.jsonl` | Q3b: SIGKILL mid-stream, reopen with the same `--session-id` |
| `clean-home.jsonl` | Q4: empty HOME, default discovery, RPC run under `strace -f -e trace=%file,connect` |
| `version-home.jsonl` | Q4: empty HOME, bare `--version` |
| `stream.bun.jsonl`, `runtimes.json` | Q5: the same stream under Bun; startup timings |

Version: `node …/cli.js --version` and `bun …/cli.js --version` both print `1.6.1` (`runtimes.json` `nodePiVersion`, `bunPiVersion`; `version-home.jsonl:3`).

## 1. Non-interactive RPC stream

### Event table

Observed order for one prompt that makes one tool call (`stream.jsonl:3–38` for `bash`, `write.jsonl:1–34` for `write`). `in` is stdin and `out` is stdout.

| # | Record | Dir | Fields observed | Notes |
|---|---|---|---|---|
| 1 | `prompt` | in | `id, type, message` | |
| 2 | `response` (`command:"prompt"`) | out | `id, type, command, success, data.disposition` | `"started"`. Arrives before any event. |
| 3 | `agent_start` | out | `type` | |
| 4 | `turn_start` | out | `type` | |
| 5 | `message_start` / `message_end` (`role:"system"`) | out | `message.{role, content, sections, toolsAdded, timestamp}` | Only on the first prompt of a process. The second prompt (`stream.jsonl:44–47`) has none. |
| 6 | `message_start` / `message_end` (`role:"user"`) | out | `message.{role, content, timestamp}` | |
| 7 | `message_start` (`role:"assistant"`) | out | `message.{role, content:[], api, provider, model, usage, stopReason:"pending", timestamp}` | |
| 8 | `message_update` `text_start` | out | `type, usage, assistantMessageEvent.{type, contentIndex}` | |
| 9 | `message_update` `text_delta` | out | `assistantMessageEvent.{type, contentIndex, delta}` | |
| 10 | `message_update` `toolcall_start` | out | `assistantMessageEvent.{type, contentIndex, id, toolName}` | |
| 11 | `message_update` `toolcall_delta` | out | `assistantMessageEvent.{type, contentIndex, delta}` | Argument JSON fragments. |
| 12 | `message_update` `text_end` | out | `assistantMessageEvent.{type, contentIndex, content}` | Arrives after the tool-call deltas, when the provider stream finishes. |
| 13 | `message_update` `toolcall_end` | out | `assistantMessageEvent.{type, contentIndex, toolCall}` | `toolCall.arguments` is parsed. |
| 14 | `message_end` (`role:"assistant"`) | out | `message.{…, stopReason:"toolUse", rawStopReason, responseId, durationMs, thinkingLevel}` | Authoritative. |
| 15 | `tool_execution_start` | out | `toolCallId, toolName, args` | |
| 16 | `tool_execution_update` | out | `toolCallId, toolName, args, partialResult` | Built-in `bash` emits two. Built-in `write` and the bridge tool emit none. |
| 17 | `tool_execution_end` | out | `toolCallId, toolName, result, isError, durationMs` | The `result` shape varies by tool, see below. `durationMs` is absent when a hook blocked the call (`approval.jsonl:23`). |
| 18 | `message_start` / `message_end` (`role:"toolResult"`) | out | `message.{role, toolCallId, toolName, content, isError, durationMs, details?, timestamp}` | |
| 19 | `turn_end` | out | `message, toolResults` | |
| 20 | `turn_start` … `message_end` (`assistant`, `stopReason:"stop"`) … `turn_end` | out | as above | Second turn, after the tool result. |
| 21 | `agent_end` | out | `messages, willRetry` | `messages` includes the system message on the first run. |
| 22 | `agent_settled` | out | `aborted` | The end of the prompt. Wait for this, not `agent_end`. |

`tool_execution_end.result` by tool:

| Tool | `result` keys | Citation |
|---|---|---|
| built-in `bash` | `content`, `structuredContent` | `stream.jsonl:25` |
| built-in `write` | `content` only | `write.jsonl:21` |
| bridge tool | `content`, `details` | `delegate.jsonl:24` |

These records are covered by later sections:

| Record | Dir | Fields observed | Notes |
|---|---|---|---|
| `abort` → `response` | in → out | `id, type`; then `id, command:"abort", success` | The response arrives after `agent_settled{aborted:true}` (`abort.jsonl:21–22`). |
| `extension_ui_request` (`method:"confirm"`) | out | `id, type, method, title, message` | Emitted after `tool_execution_start` (`approval.jsonl:20–21`). |
| `extension_ui_response` | in | `id, type, confirmed` | No `response` record follows it. |
| `get_state` → `response` | in → out | `data.{model, thinkingLevel, isStreaming, isCompacting, steeringMode, followUpMode, sessionId, sessionFile?, autoCompactionEnabled, messageCount, pendingMessageCount}` | `sessionFile` is absent with `--no-session`. |
| `get_messages`, `set_auto_retry` → `response` | in → out | `data.messages` / no data | |
| `session` header (`--mode json` only) | out | `type, version, id, timestamp, cwd` | First record of a JSON-mode run (`executor.jsonl:7`). RPC mode has none. |

`message_update` on the wire carries no cumulative `message` or `partial` (as documented in `docs/json.md`). It always carries `usage`, which stays at zero until the provider sends usage.

### Required lines (raw)

First record after the prompt, and the prompt itself (`stream.jsonl:3–4`):

```json
{"id":"req-2","type":"prompt","message":"Write a file. [[bash: printf 'written by pi' > side-effect.txt && echo wrote]]"}
{"id":"req-2","type":"response","command":"prompt","success":true,"data":{"disposition":"started"}}
```

Text delta (`stream.jsonl:14`):

```json
{"type":"message_update","usage":{"input":0,"output":0,"cacheRead":0,"cacheWrite":0,"totalTokens":0,"cost":{"input":0,"output":0,"cacheRead":0,"cacheWrite":0,"total":0}},"assistantMessageEvent":{"type":"text_delta","contentIndex":0,"delta":"Running "}}
```

Built-in `bash`: call, execution and result (`stream.jsonl:16, 22, 24, 25, 27`):

```json
{"type":"message_update","usage":{…},"assistantMessageEvent":{"type":"toolcall_start","contentIndex":1,"id":"call_1","toolName":"bash"}}
{"type":"tool_execution_start","toolCallId":"call_1","toolName":"bash","args":{"command":"printf 'written by pi' > side-effect.txt && echo wrote"}}
{"type":"tool_execution_update","toolCallId":"call_1","toolName":"bash","args":{"command":"printf 'written by pi' > side-effect.txt && echo wrote"},"partialResult":{"content":[{"type":"text","text":"wrote\n"}],"details":{}}}
{"type":"tool_execution_end","toolCallId":"call_1","toolName":"bash","result":{"content":[{"type":"text","text":"wrote\n"}],"structuredContent":{"output":"wrote\n","truncated":false,"exit_code":0,"wall_time_seconds":0}},"isError":false,"durationMs":22}
{"type":"message_end","message":{"role":"toolResult","toolCallId":"call_1","toolName":"bash","content":[{"type":"text","text":"wrote\n"}],"isError":false,"durationMs":22,"timestamp":1795789336822}}
```

Built-in `write`: execution and result (`write.jsonl:20, 21, 23`):

```json
{"type":"tool_execution_start","toolCallId":"call_1","toolName":"write","args":{"path":"notes/written.txt","content":"written by pi write"}}
{"type":"tool_execution_end","toolCallId":"call_1","toolName":"write","result":{"content":[{"type":"text","text":"Successfully wrote to notes/written.txt"}]},"isError":false,"durationMs":13}
{"type":"message_end","message":{"role":"toolResult","toolCallId":"call_1","toolName":"write","content":[{"type":"text","text":"Successfully wrote to notes/written.txt"}],"isError":false,"durationMs":13,"timestamp":1795789340019}}
```

Provider error: HTTP 500 with `set_auto_retry false` (`stream.jsonl:50, 52, 53`):

```json
{"type":"message_end","message":{"role":"assistant","content":[],"api":"openai-completions","provider":"fake","model":"fake-1","usage":{"input":0,"output":0,"cacheRead":0,"cacheWrite":0,"totalTokens":0,"cost":{"input":0,"output":0,"cacheRead":0,"cacheWrite":0,"total":0}},"stopReason":"error","timestamp":1795789336876,"errorMessage":"500: {\"message\":\"fake provider forced HTTP 500\",\"type\":\"fake_error\"}","durationMs":16,"thinkingLevel":"off"}}
{"type":"agent_end","messages":[…],"willRetry":false}
{"type":"agent_settled","aborted":false}
```

### Conclusions

- A prompt is settled at `agent_settled`. The `prompt` response only means the prompt was accepted.
- A provider failure produces no error event or second `response`. It arrives as an assistant message with `stopReason:"error"` and `errorMessage`, followed by `agent_settled{aborted:false}`. An abort uses `stopReason:"aborted"` and `agent_settled{aborted:true}` (§3).
- The existing `mapPiEvent` must handle these, which it may not see from the fake:
  - `message_*` with `role:"system"` and `role:"toolResult"`;
  - a `text_end` that arrives after tool-call deltas;
  - tool results that may or may not have `details`, `structuredContent` or `tool_execution_update`;
  - `agent_settled.aborted`.

## 2. Tool ownership

### a. Built-in tools execute inside Pi

Both tested built-ins ran in Pi's process, in Pi's cwd, and nothing reached the host between `tool_execution_start` and `tool_execution_end`:

- **`bash`** (`stream.jsonl:22–27`): the side effect is in Pi's cwd (`stream.jsonl:39`): `{"sideEffect":{"workspace/side-effect.txt (Pi cwd)":"written by pi"}}`.
- **`write`** (`write.jsonl:20–23`): the file appeared in Pi's cwd, with Pi creating the parent directory (`write.jsonl:35`): `{"sideEffect":{"workspace/notes/written.txt (Pi cwd)":"written by pi write"}}`.

RPC mode has no tool-callback or approval command: the full command list in `docs/rpc-commands.md` has none, and no capture sent one. `read` and `edit` were not run. `docs/extensions.md` lists them, with `bash` and `write`, as built-ins whose operations default to local I/O, but that is a docs claim only.

### b. Delegation works: built-ins off, `bash` overridden, execution over a local control channel

Command: `… --no-session --no-builtin-tools -e scripts/fixtures/pi-rpc/bridge-tool.ts`. The fixture registers a tool named `bash` whose `execute` sends `{toolCallId, command}` as HTTP over the Unix socket `PI_RPC_BRIDGE_SOCKET` (`<sandbox>/data/bridge.sock`). The capture script answers by running the command in `<sandbox>/host-workspace`, which is not Pi's cwd.

- The provider was offered only `["bash"]` (`delegate.jsonl:11`). With built-ins on, it was offered `["read","bash","edit","write"]` (`stream.jsonl:11`).
- The bridge ran the call (`delegate.jsonl:23`): `{"bridge":"executed","channel":"unix:<sandbox>/data/bridge.sock","call":{"toolCallId":"call_1",…},"reply":{"output":"wrote\n","exitCode":0,…}}`
- Pi recorded the host's result (`delegate.jsonl:24`):
  ```json
  {"type":"tool_execution_end","toolCallId":"call_1","toolName":"bash","result":{"content":[{"type":"text","text":"wrote\n"}],"details":{"exitCode":0,"executor":"host-bridge pid=1023541"}},"isError":false,"durationMs":22}
  ```
- The side effect landed only where the host ran it (`delegate.jsonl:39`): `{"workspace/side-effect.txt (Pi cwd)":false,"host-workspace/side-effect.txt (bridge cwd)":"written by host"}`. The built-in path was not used.

### c. Approval only reaches the host if an extension asks

`approval-gate.ts` handles `tool_call` and calls `ctx.ui.confirm`. In RPC mode that becomes `extension_ui_request` (`approval.jsonl:21`). The script answered `{"confirmed":false}`, and Pi returned `{"result":{"content":[{"type":"text","text":"Denied by host"}]},"isError":true}` with no `durationMs` (`approval.jsonl:23`). `denied.txt` was not created (`approval.jsonl:37`). `tool_execution_start` comes before the request, so a UI must not read `tool_execution_start` as "running".

### Mechanisms checked

| Mechanism | Where | What it does | Tested |
|---|---|---|---|
| `--no-builtin-tools` / `-nbt` | `pi --help` | Drops read/bash/edit/write; extension tools stay | yes, `delegate`, `executor` |
| `--tools` / `--exclude-tools` / `--no-tools` | `pi --help` | Allow- and deny-lists, or no tools at all | help only |
| `pi.registerTool` with a built-in name | `docs/extensions.md` "Overriding Built-in Tools" | Replaces the built-in "without a warning" | yes, `delegate`, `executor` |
| Extension `execute(toolCallId, params, signal, onUpdate, ctx)` | `docs/extensions.md` "Custom Tools" | Arbitrary code, here HTTP over a Unix socket to the host | yes |
| `createBashTool(cwd, { operations: BashOperations, spawnHook })`; `Read/Write/Edit/Ls/Grep/FindOperations` | `docs/extensions.md` "Remote Execution" | Keeps Pi's tool definitions and result shapes, swaps the backend. `GrepOperations` only covers the directory check; grep always runs local `rg`. | docs only |
| `tool_call` hook with `{block:true}` + `ctx.ui.confirm` | `docs/extensions.md` "tool_call", `docs/rpc-extension-ui.md` | Approval round-trip over RPC stdout/stdin | yes, `approval` |
| RPC `bash` command | `docs/rpc-commands.md` | A *user* shell command that Pi runs itself and adds to context. Not a callback. | no |
| SDK `customTools` / `tools` / `noTools` | `docs/sdk.md` | The same tool set, in process | no |

**Bypass statement.** With built-in tools enabled, which is the default, Pi runs `bash` as a child process of Pi and `write` as file I/O in the Pi process (both observed). `read` and `edit` behave the same per the docs. For those calls the Runtime facade, the Executor's per-command start and the Workspace are bypassed:

- No `Runtime.start` or `Executor.start` per command, so no per-command argv record, limits, timeout, cancel or output store.
- No `before-approved-command` checkpoint.
- The product approval gate in `docs/design/runtime.md` §8 never runs.

If the Pi process itself runs inside the Executor (option 3), its children inherit only the Pi run's process group and limits.

The bypass holds whenever a built-in tool is active. It ends only when every built-in that can change the system is disabled or overridden (`--no-builtin-tools`, an override, or `--tools` without them) and the replacement delegates to the host Runtime. An extension's `tool_call` hook can ask for approval, but the decision is made inside Pi's process, not in front of `Executor.start`.

## 3. Abort and resume

### a. Abort

During text streaming (`abort.jsonl:14–22`), `abort` was sent after the third delta. The provider saw the request closed (`abort.jsonl:16`). The tail:

```json
{"type":"message_update",…,"assistantMessageEvent":{"type":"text_delta","contentIndex":0,"delta":"w2 "}}
{"id":"req-2","type":"abort"}
{"type":"message_update","usage":{…},"assistantMessageEvent":{"type":"text_end","contentIndex":0,"content":"w0 w1 w2 "}}
{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"w0 w1 w2 "}],"api":"openai-completions","provider":"fake","model":"fake-1","usage":{…},"stopReason":"aborted","timestamp":1795789347236,"responseId":"fake-reply-1","errorMessage":"Request was aborted","durationMs":356,"thinkingLevel":"off"}}
{"type":"turn_end",…}
{"type":"agent_end","messages":[…],"willRetry":false}
{"type":"agent_settled","aborted":true}
{"id":"req-2","type":"response","command":"abort","success":true}
```

- State afterwards: `get_state` reports `isStreaming:false` and `messageCount:3` (system, user, the aborted assistant) (`abort.jsonl:24`). `get_messages` still contains the partial text `"w0 w1 w2 "`.
- The next request to the provider omitted the aborted assistant message: its roles were `["user","user"]` (`abort.jsonl` second `provider` line). The model never sees text it was cut off in.

During a built-in `bash sleep 5` (`abort.jsonl:44–59`):

- Before the abort the sleep was running (`abort.jsonl:46`, `{"sleepProcessRunning":true}`).
- `tool_execution_end` returned `{"content":[{"type":"text","text":"Command aborted"}]}` with `isError:true` (`abort.jsonl:48`).
- Pi then ran a zero-length assistant turn, `stopReason:"aborted"`, `errorMessage:"This operation was aborted"`, and settled with `aborted:true`.
- 5.5 s later the sleep was gone and `late.txt` did not exist (`abort.jsonl:59`, `{"sleepProcessRunning":false,"lateFileCreated":false}`).

Pi kills its own tool children on abort.

### b. Crash and resume

Pi was started with `--session-dir <sandbox>/sessions --session-id 7f1c2a4e-5b6d-4e8f-9a0b-1c2d3e4f5a6b`. Sequence:

1. The first start warns on stderr: `No project session found with id '7f1c2a4e-…'; creating a new session with that id.`
2. Prompt "Remember the word heron." completed.
3. Prompt `[[slow]]` started, and Pi got SIGKILL after five deltas (`{"exit":{"code":null,"signal":"SIGKILL"}}`).
4. Pi was reopened with the same arguments.

The session file after the kill (`crash-resume.jsonl`, `sessionFilesAfterKill`) has 7 entries: `session` header, `model_change`, `thinking_level_change`, then `message` entries for system, user "Remember…", assistant "ack: Remember the word heron." (`stop`), and user "Now stream a long answer. [[slow]]". The partial assistant message (`w0 … w4`) is not in the file.

On reopen, `get_state` returned the same `sessionId`, the same `sessionFile`, `messageCount:4` and `isStreaming:false`. `get_messages` returned those 4 messages. The next prompt sent the provider:

```json
[{"role":"user","text":"Remember the word heron."},{"role":"assistant","text":"ack: Remember the word heron."},{"role":"user","text":"Now stream a long answer. [[slow]]"},{"role":"user","text":"Which word did I ask you to remember?"}]
```

The conversation resumes through its last *completed* message. What is lost:

- The streaming assistant message. It is written only at `message_end`.
- Any marker that a run was interrupted. The orphaned user prompt stays in context with no reply, and the next prompt follows it directly as a second user message. Pi does not re-run it.
- Pi's in-memory run state: queue, retry, and whatever tool was running.

The resumed file gains one user and one assistant entry. It holds 9 entries and keeps one header; no second `model_change` is written (`sessionFilesAfterResume`). The host therefore needs its own run log (`run-store`) to tell the browser that a run was interrupted. Pi's session file will not say so.

## 4. Permissions and clean HOME

Bare `--version` (`version-home.jsonl`): HOME was empty before (`homeBefore: []`). The run printed `1.6.1` and exited 0, and HOME was still empty after (`version-home.jsonl:4`, `{"exit":0,"homeAfter":[],"homeFiles":[]}`). Pi writes nothing for `--version`.

RPC start, one prompt: empty `HOME`, no `PI_CODING_AGENT_DIR`, no `models.json`, default discovery, no `--no-session`. Traced with `strace -f -qq -s 512 -e trace=%file,connect` (`clean-home.jsonl`, `strace` record). Before the run HOME was empty (`homeBefore: []`). After:

| Path under HOME | Mode | Content |
|---|---|---|
| `.pi/`, `.pi/agent/` | 775 | |
| `.pi/agent/auth.json` | 600 | 2 bytes, no keys (`homeFiles`: `"keys":[]`) |
| `.pi/agent/models-store.json` | 600 | `{}` |
| `.pi/agent/sessions/--<sandbox>-workspace--/<ts>_<uuid>.jsonl` | 664 | The session: header, model change, system message with the tool schemas, user, assistant |

Paths probed but absent (all ENOENT):

- Agent dir: `~/.pi/agent/{settings.json, models.json, oauth.json, trust.json, mcp.json, keybindings.json, SYSTEM.md, APPEND_SYSTEM.md, AGENTS.md, AGENTS.MD, AGENTS.override.md, CLAUDE.md, CLAUDE.MD}`.
- Agent subdirectories: `~/.pi/agent/{extensions, skills, prompts, themes, tools, hooks, commands}`.
- `~/.agents/skills`.
- `~/.config/gcloud/application_default_credentials.json`, a credential probe for Google ADC.

Lock directories `auth.json.lock`, `models-store.json.lock` and `trust.json.lock` are created and removed (`mkdir`, `rmdir`). Nothing was written to `~/.config`, nothing outside `~/.pi`, and nothing was installed. `trust.json` was probed but not written.

Outside HOME, the trace shows only these paths under the real home: `$REAL_HOME/.local/bin/node`, `$REAL_HOME/.local/node/bin/node` (the `PATH` lookup of `node`) and `$REAL_HOME/bangent-wt` (the parent of the repo, where the CLI is loaded from). No real-home config, credential or dotfile was touched. The only `connect` was `127.0.0.1:<fake provider port>`. With `PI_OFFLINE=1`, no other socket was opened.

Not measured: paths outside both homes (`/etc`, `/proc`, the workspace), and behavior without `PI_OFFLINE`.

What isolation requires, from what Pi read:

1. A private `HOME` or a private `PI_CODING_AGENT_DIR`. An RPC start writes `auth.json` and `models-store.json`, and reads extensions, skills, settings, trust and `AGENTS.md` from there. The gcloud probe reads `$HOME/.config`, so `PI_CODING_AGENT_DIR` alone does not hide `~/.config`.
2. An environment built from an allowlist. Pi reads provider keys from the environment (`pi --help` lists over 40), and built-in `bash` inherits Pi's environment. The Executor's `env` layers on the inherited environment, so every other inherited variable must be set to `null`, as the `executor` scenario does.
3. `--offline` or `PI_OFFLINE=1`, plus `PI_SKIP_VERSION_CHECK=1` and `PI_TELEMETRY=0`.
4. An explicit `--session-dir` under the server's data directory. Otherwise sessions go to `$HOME/.pi/agent/sessions/--<cwd>--/`, and the file holds prompts, tool schemas and tool output.
5. Project resources: `--no-approve` (or no `.pi/` in the project), and `--no-context-files` if project `AGENTS.md`/`CLAUDE.md` should not enter the prompt (`docs/security.md`: these load regardless of trust).
6. None of this is a sandbox. `docs/security.md` is explicit that tools keep the permissions of the Pi process.

## 5. Node vs Bun and startup cost

Definitions:

| Measure | Definition |
|---|---|
| `version` | Wall time of `<runtime> cli.js --version`, spawn to exit. |
| `ready` | From `spawn()` of `<runtime> cli.js --mode rpc …` (fresh HOME, fake provider) to the `get_state` response, written to stdin at spawn. |
| `firstDelta` | From writing `prompt` to the first `text_delta`, with a local provider that answers at once. |

Five runs each (`runtimes.json`):

| Runtime | Pi | version ms | ready ms | median ready | first delta ms (median) |
|---|---|---|---|---|---|
| Node v24.22.3 | 1.6.1 | 762, 837, 723, 780, 965 | 1162, 1182, 1489, 1410, 1267 | **1267** | 145 |
| Bun 1.4.5 | 1.6.1 | 2009, 1951, 1822, 1916, 1966 | 1542, 1596, 1822, 1791, 1713 | **1713** | 210 |

Bun runs the CLI bundle. `stream.bun.jsonl` yields the same `dir`/`type` sequence as `stream.jsonl` (`"sameEventSequence": true`) and the same side effect (`"written by pi"`). Bun is slower on every measure: about 0.4 s more to ready, 1.2 s more for `--version`, and about 65 ms more to the first delta. Earlier runs on the same day gave Node 1117 ms and Bun 1514 ms median ready, so treat ±150 ms as noise. Use Node for the Pi process.

## 6. Pi inside the Executor today

Fixed product shape: `Runtime.start` launches `pi --mode rpc` inside the Executor, and the host runs only the control plane. The `executor` scenario starts Pi through the repo's `LocalExecutor` with no changes. `outputLimitBytes` defaults to 1048576 (`executor.jsonl:1`).

| Run | Command | Result | Citation |
|---|---|---|---|
| `rpc` | `node cli.js --mode rpc … --no-session` | Exits by itself after 1286 ms, `{"kind":"exited","code":0}`, 0 bytes of stdout. No command could be sent. | `executor.jsonl:4` |
| `json-capped` | `node cli.js --mode json … "<prompt with bash>"`, `outputLimitBytes: 4096` | Pi ran the prompt and the tool; `executor.txt` was created. Of the 26642 bytes Pi wrote, 4096 were delivered (`truncated:true`), and the fourth record was cut mid-line. | `executor.jsonl:7–13` |
| `json-bridge` | `--mode json --no-builtin-tools -e bridge-tool.ts`, default cap | The provider was offered only `["bash"]`. The tool call crossed `unix:<sandbox>/data/bridge.sock`, and the host ran the command as a separate `LocalExecutor` run (`"executor":"LocalExecutor run c1bcaa72-…"`). `bridged.txt` appeared only in the bridged run's project root. 16383 bytes, not truncated. | `executor.jsonl:23, 35, 36, 50` |

Details:

- **`rpc`:** the Executor spawns with `stdio: ['ignore', 'pipe', 'pipe']` (`apps/web/server/executor/executor.ts:304`), so Pi's stdin is `/dev/null`. Pi reads EOF, which `docs/rpc.md` "Shutdown" defines as a request for orderly shutdown. `Run` exposes no writer (`executor.jsonl:3`: `cancel, exit, id, info, pid, …`, no `stdin`/`write`), and `RunSpec` has no stdin field (`apps/web/server/executor/types.ts:12–28`).
- **`json-capped`:** the cap counts bytes, so it cuts records anywhere (`executor.jsonl:12`, `unparsableStdoutLine`). The default 1 MiB cap is reached by a long session: `agent_end` repeats every message of the run.
- **`json-bridge`:** this is option 1's tool chain running inside the current Executor (`executor.jsonl:50`): `{"workspace/bridged.txt (Pi cwd)":false,"host-workspace/bridged.txt (bridged run)":true}`. It used one-shot `--mode json` and a different `projectRoot` for the bridged command, because of the next point.
- **One run per workspace:** the Runtime facade allows one run per workspace. `#claim` throws `workspace_running` while another run is in progress (`apps/web/server/runtime/runtime.ts:225–228`). If Pi is itself a `Runtime.start` run on the project, every command it bridges back is refused. This comes from reading the code; no capture exercised it.

Conclusion:

- **What works now:** Pi 1.6.1 runs inside the current Executor. Built-ins off plus the bridge over a Unix socket works from there, with each command a separate Executor run.
- **What is blocked:** RPC mode cannot run there. Pi has no stdin, so it exits at once and no command (`prompt`, `abort`, `extension_ui_response`) can reach it. Any long run can also lose protocol records to the output cap.

Missing Executor capabilities:

1. A writable stdin, or a separate protocol pipe (for example fd 3/4), on a run.
2. A protocol stream that is delivered whole and is neither capped nor stored as captured output.
3. A long-lived run (no `timeoutMs`).
4. A Runtime notion of an agent-host run that does not claim the workspace the way a command run does. Otherwise bridged commands collide with `workspace_running`, and checkpoints wait for the Pi run (`docs/design/runtime.md` §9.3).

## Integration options

The terms come from `docs/design/runtime.md`: Session → approval gate → Runtime facade (`start` → checkpoints → Executor `local`), Workspace = project directory plus checkpoints. For each option, "Pi lives" says where the Pi process sits relative to the Executor.

### 1. Pi inside the Executor; tool execution handed to the host Runtime

**Pi lives** inside the Executor. `Runtime.start` launches `node <pi>/cli.js --mode rpc --no-builtin-tools --no-extensions -e <bridge extension> --offline --session-dir <data>/pi`, in the project, with an allowlisted environment. The host keeps only the control plane: the RPC protocol pipe, approval, the bridge server, checkpoints.

The bridge extension registers `read`, `bash`, `edit` and `write` with Pi's own definitions. `create*Tool(cwd, { operations })` keeps the prompt text and result shapes. Its operations call the host Runtime over a Unix socket in the data directory. The host runs each command as its own approved `Runtime.start`, and each file operation in the Session.

- **Preserves**:
  - Pi's process is under the Executor: process group, cancel, limits, cwd validation, a run record.
  - Every command still goes through Session → approval → `Runtime.start` as a separate run, with argv, limits, timeout, cancel, output store and pre/post checkpoints.
  - File writes are visible to the Session for turn-end checkpoints.
  - Pi keeps the agent loop, retries, compaction and the session file. A Pi crash does not take the server down.
- **Bypasses**: nothing on the command path, as long as no built-in stays active. Runs inside the Pi run: provider HTTP, extension code, and `read`/`edit`/`write` unless delegated (`grep` cannot be delegated, so leave it off).
- **Evidence**: delegation (`delegate.jsonl`) and the full chain inside the current Executor (`executor.jsonl:23–50`, one-shot JSON mode). One bridged call took `durationMs: 22`. Pi startup is about 1.2–1.3 s on Node.
- **Cost**:
  - **Executor capability work first (§6).** Interactive stdio or a dedicated protocol pipe on a run, an uncapped and unstored protocol stream, no wall-clock timeout for the Pi run, and a Runtime run kind for the agent host that does not take the workspace claim that its own bridged commands need. These are changes to `apps/web/server/executor` and `apps/web/server/runtime` interfaces, so they need their own ADR and tests; a bridge extension alone is not enough.
  - The bridge extension, about 150 lines, using `Operations`.
  - A socket server in the data directory, with a per-run token passed in the env and kept out of logs.
  - Mapping `bash` to `RunSpec` (`['bash','-c',cmd]`) and abort (the tool `signal`) to `RuntimeRun.cancel()`.
- **Failure modes**:
  - **Executor not extended:** an RPC Pi exits on stdin EOF (`executor.jsonl:4`), or the cap cuts the protocol stream mid-record (`executor.jsonl:12`).
  - **Workspace claim not split:** bridged commands fail with `workspace_running`.
  - **Bridge socket down, or Pi restarted:** the tool errors and the model sees `isError`.
  - **Pi run cancelled or killed while a bridged command runs:** that command is a separate run and continues until the Session cancels it. The conversation loses the call (§3b).
  - **A Pi upgrade** renames a built-in or changes `Operations`: pin and re-run this spike.
  - **Discovery:** a tool loaded from `~/.pi` or the project re-adds a built-in path unless HOME is private and `--no-extensions` and `--no-approve` are set.

**Rejected variant: Pi under the Bun server with delegated tools.** It is what `delegate.jsonl` ran, and it proves the tool mechanism, but Pi's process then sits outside the Executor: no process group, limits, cancel or run record for the agent itself. That is not the product shape, and it is not recommended for v0.

### 2. SDK in process with injected tools

**Pi lives** inside the Bun server process, outside the Executor entirely. `createAgentSession({ customTools, noTools, sessionManager, settingsManager, resourceLoader })` runs in the server, and the custom tools call the Session and Runtime directly.

- **Preserves**: the command path of option 1 (each command an approved `Runtime.start`), with no IPC, typed in-process events, and direct abort signals.
- **Bypasses**: the Executor for the agent itself, plus process isolation. Pi's code, extensions and codemode workers share the server's event loop, memory and crash domain, with no Executor limits or cancel. Pi exceptions and long synchronous work hit `/api` and SSE directly.
- **Cost**: Pi becomes a runtime dependency of `apps/web` (117 new package entries in `bun.lock`, including its own `undici`, `typebox` and the WASM `quickjs-wasi`). In-memory settings and a resource loader must be built to avoid `~/.pi`. No Executor change is needed. Not measured here: the SDK in process under Bun. Only the CLI bundle was run under Bun.
- **Failure modes**: a Pi bug or hang stalls the server. Version coupling means every Pi upgrade is a server upgrade. Dependency conflicts. The process markers (`AI_AGENT`, `PI_CODING_AGENT`) and the `PI_*` session environment are not set automatically (`docs/environment-variables.md`).

### 3. Pi inside the Executor with its built-ins; wrap the whole session

**Pi lives** inside the Executor, the same as option 1, but built-ins stay on and run as children of the Pi run. `Runtime.start` launches `pi --mode rpc` as one long run, and the Workspace checkpoints around it.

- **Preserves**: one process lifecycle under the Executor: cwd validation, limits, timeout, process-group kill. One checkpoint pair per session run. Pi kills its own tool children on abort (§3a). Tools run in Pi's cwd, inside the Pi run (`executor.jsonl:13`, `executor.txt` created by built-in `bash`).
- **Bypasses**: per-command approval, because built-in `bash`/`write` never reach the gate, and the approval-gate extension decides inside Pi, after `tool_execution_start`. It also bypasses per-command checkpoints, limits, cancel and output records. The Executor's view of the project is "one command that ran for an hour".
- **Cost**: the same Executor capability work as option 1, items 1–3 in §6: stdin or a protocol pipe, an uncapped protocol stream, no timeout. Item 4 is not needed, because no command is bridged back. Each built-in that runs must then be accounted for as part of one opaque run, and a session-long run blocks checkpoints (`docs/design/runtime.md` §9.3).
- **Failure modes**:
  - A destructive command runs without inline approval. This breaks the AGENTS.md invariant.
  - Rewind granularity is the whole session, and turn-end checkpoints wait for the run.
  - Without the Executor change, the same stdin-EOF exit and mid-record cut as option 1 (`executor.jsonl:4, 12`).

### Comparison

| | Pi process | Agent under Executor | Each command approved and checkpointed | Executor change needed |
|---|---|---|---|---|
| 1 | Executor run | yes | yes | stdin/protocol pipe, uncapped protocol, no timeout, agent-host run kind |
| 2 | Bun server | no | yes | none |
| 3 | Executor run | yes | no | stdin/protocol pipe, uncapped protocol, no timeout |

### Recommendation for local v0

**Option 1, gated on the Executor capability work in §6.**

- **Why:** it is the only option that keeps both product rules. Pi itself runs inside the Executor, and each destructive command is approved inline and gated in front of `Executor.start` (AGENTS.md, `docs/design/runtime.md` §8).
- **Evidence it works on 1.6.1:** the tool mechanism (`delegate.jsonl`), and the same chain running inside today's Executor in one-shot mode (`executor.jsonl:23–50`).
- **What blocks RPC mode:** the missing Executor stdio and uncapped protocol stream (`executor.jsonl:4, 12`), and the one-run-per-workspace claim. These come first, as their own ADR and tests.
- **Not recommended:** the host-Pi variant, which puts Pi outside the Executor. Option 2 also takes the agent out of the Executor. Option 3 drops per-command approval.

## Open items this spike did not answer

- Delegating `read`/`edit` through `Operations` was taken from the docs, not run. Built-in `read`/`edit` were not run either. `bash` (built-in and delegated) and built-in `write` were run.
- The bridge token, and bridged abort mapped to `RuntimeRun.cancel()`, were not built.
- RPC Pi inside an Executor with stdin support was not run, because that capability does not exist yet.
- The `workspace_running` collision comes from reading `runtime.ts`; no capture exercised it.
- Behavior without `PI_OFFLINE`, such as the version check and model catalog refresh, was not traced.
- Steering and follow-up queues, compaction and auto-retry events were not captured.
