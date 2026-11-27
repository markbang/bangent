# 0004 — Local provider: fake by default, Pi on request

Date: 2026-11-28
Status: accepted

## Context

The chat server ran only the fake provider. The Pi host (`docs/design/runtime.md` §9.7) could run Pi on the bridge tools with approval, but nothing selected it, gave it a model, bound a chat session to a directory or stopped a run over HTTP. Ordinary tests and CI must keep running without a key or network.

## Decision

- **Default fake.** Unset `BANGENT_PROVIDER` is `fake`, unchanged. `BANGENT_PROVIDER=pi` (or `BANGENT_PI=1`) enables Pi. Any other value stops the server at start with the reason.
- **Model and key.** Pi uses its built-in Anthropic provider, `--provider anthropic`, model `BANGENT_PI_MODEL`, default `claude-sonnet-4-5`. The key is `ANTHROPIC_API_KEY` from the server's environment; it is the only variable added to Pi's allowlisted environment, and it is never logged or answered by `/api/config`. The repository holds no key. Real Pi runs without `--offline`; the fake model stays offline.
- **Fallback.** If `pi` is requested and the key is unset, or Pi cannot start (the pinned Pi or `node` is missing, the tool socket path is too long, the runtime does not open), the server runs `fake` and says why: in its one startup line and in `/api/config` as `fallback`. It never pretends Pi is running.
- **Workspace per session.** A chat session's tools work in `<root>/<session id>`, created on first use and reused after a restart. `<root>` is `BANGENT_WORKSPACE_ROOT` (an absolute path), else `<cwd>/.data/workspaces`; `/api/config` reports it and whether it came from the environment or the default.
- **Stop.** `POST /api/chat/:runId/stop` ends the run through `SandboxProvider.stop`: Pi is aborted, its host closed and its process group gone before the run store finishes the run. A dropped first stream of a provider that can stop runs is the same stop, so the chat page needs no change.

## Consequences

- Without a key nothing changes: tests, CI and `bun run start` run the fake provider. `bun scripts/smoke-local.ts` is the one check against the real model, and it skips with its reason without a key.
- A stopped run's host is restarted for the next prompt, resuming the same Pi session; a stop costs one Pi start.
- Pi only reaches the network the Anthropic provider needs; its other startup traffic is still off (`PI_SKIP_VERSION_CHECK`, `PI_TELEMETRY=0`), but catalog refreshes are no longer suppressed.
- Workspace directories outlive their chat sessions; they hold the user's files and are not deleted with a session.
- The fake provider cannot stop work it does not do; its first stream may drop and be resumed, as before.
