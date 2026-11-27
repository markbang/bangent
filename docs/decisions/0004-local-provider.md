# 0004 — Local provider: fake by default, Pi on request

Date: 2026-11-28
Status: accepted

## Context

The chat server ran only the fake provider. The Pi host (`docs/design/runtime.md` §9.7) could run Pi on the bridge tools with approval, but nothing selected it, gave it a model, bound a chat session to a directory or stopped a run over HTTP. Ordinary tests and CI must keep running without a key or network.

## Decision

- **Default fake.** Unset `BANGENT_PROVIDER` is `fake`, unchanged. `BANGENT_PROVIDER=pi` (or `BANGENT_PI=1`) enables Pi. Any other value stops the server at start with the reason.
- **Model and key.** Pi uses its built-in Anthropic provider, `--provider anthropic`, model `BANGENT_PI_MODEL`, default `claude-sonnet-4-5`. The key is `ANTHROPIC_API_KEY` from the server's environment; it is the only variable added to Pi's allowlisted environment, and it is never logged or answered by `/api/config`. The repository holds no key. Real Pi runs without `--offline`; the fake model stays offline.
- **No fallback.** An explicit `pi` never runs the fake provider. If the key is unset, the model is invalid, or Pi cannot start (the pinned Pi or `node` is missing, the tool socket path is too long, the runtime does not open), the server still starts as `pi`, logs that Pi is unavailable and why, and reports it in `/api/config` as `error`; every chat run streams that reason as an `error` part and no assistant text. A run that fails later streams Pi's own error text, and `/api/config` shows it until a run answers. A missing key is an error, not a reason to pretend.
- **Workspace per session, outside the repository.** A chat session's tools work in `<root>/<session id>`, created on first use and reused after a restart. `<root>` is `BANGENT_WORKSPACE_ROOT` (an absolute path), else the user's data directory (`~/.local/share/bangent/workspaces`, `~/Library/Application Support/bangent/workspaces`, `%LOCALAPPDATA%\bangent\workspaces`). A root inside the Git repository holding the server's working directory stops the server at start and names the repository: workspaces never nest in the product's repository, and Pi there would inherit the repository's `AGENTS.md` and context files from the parent directories. `/api/config` reports the root and whether it came from the environment or the default.
- **Preflight.** `bun run pi:check` runs Pi once against Anthropic with `Hi` and reports the model and elapsed time, never the key; without the key it says so and makes no call.
- **Stop.** `POST /api/chat/:runId/stop` ends the run through `SandboxProvider.stop`: Pi is aborted, its host closed and its process group gone before the run store finishes the run. A dropped first stream of a provider that can stop runs is the same stop, so the chat page needs no change.

## Consequences

- Without `BANGENT_PROVIDER=pi` nothing changes: tests, CI and `bun run start` run the fake provider. `bun run pi:check` and `bun scripts/smoke-local.ts` are the checks against the real model; both skip with their reason without a key.
- A misconfigured `pi` server is visibly broken (startup line, `/api/config`, the chat's error) rather than quietly answering with stub text.
- A stopped run's host is restarted for the next prompt, resuming the same Pi session; a stop costs one Pi start.
- Pi only reaches the network the Anthropic provider needs; its other startup traffic is still off (`PI_SKIP_VERSION_CHECK`, `PI_TELEMETRY=0`), but catalog refreshes are no longer suppressed.
- Workspace directories outlive their chat sessions; they hold the user's files and are not deleted with a session.
- The fake provider cannot stop work it does not do; its first stream may drop and be resumed, as before.
