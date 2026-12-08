# 0023 — Revalidate read-only answers; memo what changes slowly

Date: 2026-11-30
Status: accepted

## Context

Opening a chat listed the projects, opening settings read the settings, and switching sessions asked Pi for its models and commands, every time. Static files that are not content-hashed (the manifest, icons, the mark) were sent whole on every visit. The proxy in front of the agent forwarded a fixed list of request headers, so a browser's `If-None-Match` never reached the answer that could have used it.

## Decision

- Read-only owner answers carry `cache-control: private, no-cache` and a strong `ETag` over the body (`jsonCached` in `packages/internal/src/http.ts`): config, settings, projects, the session list's JSON, models, commands and files. `no-cache` rather than `max-age` because asking for models starts Pi before the answer can be revalidated; the body is still saved and the next request answers 304.
- Shared sessions and previews keep `no-store`. They expose another owner's conversation or project files, and revocation must not wait for a validator.
- `agentClient` forwards `if-none-match` and `if-modified-since` on GET and HEAD, and nothing else.
- Hashed `/assets/*` stay `immutable`. Other static files get a weak `W/"mtime-size"` tag and `public, no-cache`; a matching request answers 304.
- The browser memoizes slow reads in `apps/web/src/request-cache.ts`, one entry per key, with a TTL: settings 30 s, projects 5 min, each session's models and commands 60 s. Concurrent callers share one request. A failed reload keeps the previous answer; a write forgets what it changed.

No query library was added. Four reads, one small module.

## Measured

2026-11-30, Bun 1.4.5, in-process:

- `bun test apps/web/test/request-cache.test.ts apps/web/test/static-file.test.ts`: 11 pass. The memo loads once inside its TTL, shares one request between concurrent callers, reloads after expiry and after `forget`, and leaves the previous answer on failure. A static manifest answers 200 with an `etag`, then 304 with no body.
- `bun test packages/server/test/http-cache.test.ts`: 1 pass. Each read-only route answers 200 with an `etag`, then 304 through the proxy with `if-none-match`, which also proves the header is forwarded.

## Consequences

- A 304 saves the body, not the round trip. Revalidation of models still starts an idle Pi.
- The memo can be stale for its TTL: a project or a provider saved in another tab appears after the TTL, a navigation that refetches, or a reload.
- Rolling back is reverting these files. A response without an `ETag` is still valid; browsers simply fetch it whole.
