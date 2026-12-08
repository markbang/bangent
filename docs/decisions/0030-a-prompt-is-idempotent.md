# 0030 — A prompt is idempotent by its request id

Date: 2026-11-30
Status: accepted; amended by 0031 (receipts are kept in the session file and outlive the live session)

## Context

On a slow phone network a message sometimes landed twice. A prompt is a POST, and nothing in the path treats it as one submission: a browser that resends a request whose connection died, a proxy, or the page's own Retry after the answer was lost can all deliver the same submission again. The page already gave every submission a `requestId`, but only to match Pi's receipt to the local bubble; the agent ignored it beyond echoing it back.

## Decision

- **`LiveSession` answers a repeated request id from memory.** It keeps the last 64 ids it answered, the same span as the view's `promptReceipts`, and returns the first answer without prompting Pi again. A duplicate that arrives while the first is still being taken shares its promise.
- **A refused prompt forgets its id**, so a retry after the cause is fixed (trust, a resume in progress) can still go through.
- **The id belongs to one live session, in memory.** The receipts already work this way; an agent restart is the boundary.
- The page keeps generating one id per submission (`useSubmissions`) and reuses `item.id` when the user retries a failed bubble, so both retry paths carry the same key.

## Measured

2026-11-30, Bun 1.4.5, Pi 1.6.1, stub model, in-process:

- `packages/server/test/sessions.test.ts`: "a prompt whose request id arrives twice is prompted once, and a new id still goes through" passes. A retry after the run settled and two deliveries arriving together each leave one user message; a different request id with the same text still prompts.

## Consequences

- A submission the network delivers twice runs once. The answer is the first disposition (`started`), even if that run has since ended.
- A request id is forgotten when the agent restarts, so a retry that crosses a restart can still duplicate. That window is a reconnect, not a network retry.
- Rolling back is reverting this change. `requestId` is optional in the protocol, so older clients and older agents keep working.
