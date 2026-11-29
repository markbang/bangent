# 0002 — Chat wire

Date: 2026-11-27
Status: superseded by 0013

## Context

Spike 3: the browser sends `UIMessage[]`, the sandbox answers in Pi JSON events, and a phone on a flaky network must reconnect without duplicating parts.

## Decision

- Hono owns `/api` (ADR 0001). `apps/web/server.ts` routes `/api/*` to `createChatApp` before static files and TanStack Start. Server code lives in `apps/web/server/`, outside `src/`, so it never enters the client bundle.
- `POST /api/chat` with `{ messages }` validates them with `safeValidateUIMessages`, plus an explicit allowlist of part types (`text`, `reasoning`, `source-url`, `source-document`, `file`, `reasoning-file`, `dynamic-tool`, `custom`, `step-start`, `steering-message`, `data-*`, `tool-*`). Anything else is `400 invalid-messages`.
- The response is SSE with `UI_MESSAGE_STREAM_HEADERS` (`x-vercel-ai-ui-message-stream: v1`). Each event is unnamed and has `id: <runId>:<seq>` and `data: <UIMessageChunk JSON>`. `seq` starts at 1 and increases by one per chunk.
- Pi events map to chunks through a pure reducer, `mapPiEvent(state, event)`. Pi messages have no id, so the mapper names each assistant message `<runId>-<n>`. Block ids are `<messageId>:text:<contentIndex>` and `<messageId>:reasoning:<contentIndex>`. Tool calls are `dynamic: true`. `agent_settled` emits `finish`. Lifecycle events and unknown events map to nothing.
- A run is independent of its HTTP response. It keeps producing chunks after the client disconnects.
- Resume: `POST /api/chat` or `GET /api/chat/:runId` with `Last-Event-ID: <runId>:<seq>`, `?lastEventId=`, or its alias `?cursor=`. The reply replays chunks from `seq + 1`, then follows live chunks until the run finishes. On POST the body is ignored. On GET the cursor's run must match the path. A GET with no cursor replays from `seq` 0.
- A cursor equal to the last seq of a finished run returns `200` with an empty SSE body, never `204`, so clients treat it like any other stream.
- The run log (`RunStore`) is SQLite through `bun:sqlite`, at `BANGENT_DB` or `<cwd>/.data/bangent.sqlite`. Table `runs` holds `run_id`, `created_at`, `finished_at`, `last_seq`; table `events` holds one JSON `UIMessageChunk` per `(run_id, seq)`. `append` bumps `last_seq` and inserts the event in one transaction. Live readers are woken in-process; replay reads from the table, so a cursor works the same before and after a restart.
- Migrations are forward-only SQL files in `apps/web/server/db/migrations/NNNN-name.sql`. `PRAGMA user_version` records the last applied one; startup applies the rest in order, one transaction each. A database newer than the code fails startup with an upgrade message.
- Restart: a run still unfinished when the store opens has lost its producer. It gets an `error` chunk (`The run was interrupted by a server restart.`) and is marked finished, so readers end instead of waiting forever.
- Retention: at most `maxRuns` runs (default 100, set on `new RunStore({ maxRuns })`). After each `create` and `finish`, the oldest finished runs, by `created_at` then insertion order, are deleted with their events until the count is back at the cap. Active runs are never evicted, so the count can exceed the cap while more than `maxRuns` runs are active. A cursor into an evicted run gets `404 run-not-found`.
- Heartbeat: every SSE response writes a `: ping` comment every `heartbeatMs` (default 15 s, an option of `createChatApp`) until the run finishes or the client leaves. `apps/web/server.ts` sets Bun's `idleTimeout` to 30 s; the 10 s default would close the stream between pings.
- Boundary lint: `scripts/check-server-boundary.ts` fails if any file under `apps/web/src/` or `packages/ui/src/` imports a module in `apps/web/server/` (or `apps/web/server.ts`), resolved from relative paths, aliases and literal dynamic imports, or if any file other than `apps/web/server/chat/e2b-provider.ts` imports `e2b` or `@e2b/*`. `bun run test` runs it after `bun test`; `apps/web/test/server-boundary.test.ts` runs it inside `bun test`.
- Errors are JSON `{ error: { code, message } }` and carry no stack traces:

  | Case | Status | Code |
  | --- | --- | --- |
  | Malformed cursor, negative seq, missing run id, or path/cursor mismatch | 400 | `invalid-cursor` |
  | Unknown run | 404 | `run-not-found` |
  | `seq` past the run's last seq | 409 | `cursor-out-of-range` |
  | Bad JSON body, non-array `messages`, or unknown part type | 400 | `invalid-messages` |

## Limits

- The only `SandboxProvider` is `createFakePiProvider`: a stub model that echoes the last user text as deterministic Pi events. The E2B provider from spike 2 replaces it behind the same interface.
- A run cannot continue across a restart: it ends with the interruption error and the client has to send the prompt again. Continuing a run needs the sandbox to outlive the host process, which is the E2B provider's job.
- One process owns the database. Live wake-ups are in-process, so a second server on the same file would replay but not follow another process's live runs.
- The boundary lint cannot resolve a dynamic `import()` whose specifier is not a string literal.

## Evidence

`bun test apps/web/test/chat-api.test.ts` drives the Hono app through `app.fetch(new Request(...))` with no ports. The resume test reads 3 events, cancels, resumes from the last id, and asserts that `readUIMessageStream` rebuilds the same parts as an uninterrupted run, with no repeated event id. The persistence test closes the store, opens a new one on the same file, and asserts that `?cursor=<runId>:0` and a mid-run `Last-Event-ID` both rebuild the pre-restart parts. `apps/web/test/run-store.test.ts` covers migrations on a fresh and a migrated file, eviction with `maxRuns: 2`, and interrupted-run recovery. The heartbeat test runs `delayMs: 60` with `heartbeatMs: 10` and asserts `: ping` frames alongside a stream that still parses.
