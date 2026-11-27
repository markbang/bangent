# 0002 — Chat wire

Date: 2026-11-27
Status: accepted

## Context

Spike 3: the browser sends `UIMessage[]`, the sandbox answers in Pi JSON events, and a phone on a flaky network must reconnect without duplicating parts.

## Decision

- Hono owns `/api` (ADR 0001). `apps/web/server.ts` routes `/api/*` to `createChatApp` before static files and TanStack Start. Server code lives in `apps/web/server/`, outside `src/`, so it never enters the client bundle.
- `POST /api/chat` with `{ messages }` validates them with `safeValidateUIMessages`, plus an explicit allowlist of part types (`text`, `reasoning`, `source-url`, `source-document`, `file`, `reasoning-file`, `dynamic-tool`, `custom`, `step-start`, `steering-message`, `data-*`, `tool-*`). Anything else is `400 invalid-messages`.
- The response is SSE with `UI_MESSAGE_STREAM_HEADERS` (`x-vercel-ai-ui-message-stream: v1`). Each event is unnamed and has `id: <runId>:<seq>` and `data: <UIMessageChunk JSON>`. `seq` starts at 1 and increases by one per chunk.
- Pi events map to chunks through a pure reducer, `mapPiEvent(state, event)`. Pi messages have no id, so the mapper names each assistant message `<runId>-<n>`. Block ids are `<messageId>:text:<contentIndex>` and `<messageId>:reasoning:<contentIndex>`. Tool calls are `dynamic: true`. `agent_settled` emits `finish`. Lifecycle events and unknown events map to nothing.
- A run is independent of its HTTP response. It keeps producing chunks after the client disconnects.
- Resume: `POST /api/chat` or `GET /api/chat/:runId` with `Last-Event-ID: <runId>:<seq>`, or `?lastEventId=`. The reply replays chunks from `seq + 1`, then follows live chunks until the run finishes. On POST the body is ignored. On GET the cursor's run must match the path. A GET with no cursor replays from `seq` 0.
- A cursor equal to the last seq of a finished run returns `200` with an empty SSE body, never `204`, so clients treat it like any other stream.
- Errors are JSON `{ error: { code, message } }` and carry no stack traces:

  | Case | Status | Code |
  | --- | --- | --- |
  | Malformed cursor, negative seq, missing run id, or path/cursor mismatch | 400 | `invalid-cursor` |
  | Unknown run | 404 | `run-not-found` |
  | `seq` past the run's last seq | 409 | `cursor-out-of-range` |
  | Bad JSON body, non-array `messages`, or unknown part type | 400 | `invalid-messages` |

## Limits

- The run log (`RunStore`) lives in process memory. It is lost on restart and grows until the process exits. The invariant that sessions survive a host restart needs SQLite behind the same `append` and `read` interface before feature work.
- The only `SandboxProvider` is `createFakePiProvider`: a stub model that echoes the last user text as deterministic Pi events. The E2B provider from spike 2 replaces it behind the same interface.
- Bun's default 10 s idle timeout can close a quiet stream. The client then resumes from its cursor. A heartbeat can come later.

## Evidence

`bun test apps/web/test/chat-api.test.ts` drives the Hono app through `app.fetch(new Request(...))` with no ports. The resume test reads 3 events, cancels, resumes from the last id, and asserts that `readUIMessageStream` rebuilds the same parts as an uninterrupted run, with no repeated event id.
