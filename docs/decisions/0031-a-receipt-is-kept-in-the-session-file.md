# 0031 — A submission's receipt is kept in the session file

Date: 2026-12-08
Status: accepted
Amends: 0030 (a prompt is idempotent by its request id) — its "the id belongs to one live session, in memory" item and the consequence that a retry crossing a restart can duplicate.

## Context

0030 made a repeated request id answer from memory: the last 64 ids of one `LiveSession`. That memory goes away whenever the live session does. That happens after 10 minutes idle, on an agent restart, and on a deploy. A phone that lost the answer to a prompt often comes back after exactly one of those. The resend then prompts Pi a second time, and the snapshot it reads has no receipt to say the first one landed.

Both clients worked around it. The web (#38) and Android (#37) each added an "unconfirmed" state and a dialog that asks the owner before resending, because a resend could run twice. A `!` command had no request id at all.

## Decision

- **The session file records each submission Pi takes.** When Pi takes a prompt (`started`, `queued` or `handled`), or a `!` command starts, `LiveSession` appends a custom entry `bangent_prompt` `{ requestId, disposition }` to Pi's session file. It does this before it publishes `bangent_prompt_taken`. Pi's model context, history pages, search, export and shared sessions ignore custom entries, as they already ignore `bangent_turn`.
- **Opening a session reads them back.** `LiveSession` seeds its answers from every `bangent_prompt` entry. A repeated id is answered with the disposition it first got, however long ago and however many hosts ago.
- **The view carries them.** `bangent_messages` gains `receipts`: the last `receiptSpan` (64) recorded ids, oldest first. The reducer sets `promptReceipts` from it, so the first snapshot after a reopen or a restart already shows which submissions landed.
- **`!` commands take a request id too.** `POST /api/sessions/:id/bash` accepts an optional `requestId` with the prompt's format. A repeat answers 202 and runs nothing. The SDK's `sessions.bash` takes it as a fourth argument.
- **A refused submission records nothing**, as before, so a retry after the cause is fixed goes through.

## Measured

2026-12-08, Bun 1.4.5, Pi 1.7.0, stub model, in-process (`packages/server/test/sessions.test.ts`):

- "a request id outlives its live session": one prompt, then the host stops (an idle close), then the same id again. The answer is `started` with one user message. After a restart on the same data, the snapshot's `promptReceipts` is `['kept-across-hosts']`, and the same id is answered without a second user message. On the code before this change the reopen step had two user messages.
- "a `!` command whose request id arrives twice runs once": the repeat runs nothing, before and after a restart, and the receipt is in the restarted snapshot. Before this change the receipt list was empty.

## Consequences

- A client may resend a submission with the same id until it gets an answer. That is the contract the next client change builds on: the "unconfirmed, resend?" question has no case left on the server's side.
- A queued prompt (`steer` or `followUp` while Pi answers) records its receipt when Pi queues it. Pi's queue lives in memory, so an agent restart before the queue drains loses the message while its receipt stays. Run recovery (0020) does not restore the queue. The message was lost before this change too, but its receipt went with it; now the receipt outlives it. The fix belongs to the queue, not here.
- A new session's file is written with its first assistant message (0013, measured). A receipt from before that, such as an extension command that answers without a model call in an empty session, lives only as long as the host.
- A fork or clone copies the receipts with the entries. Ids are per submission, so a copy never answers another submission.
- Rolling back is reverting this change. Older agents ignore the `bangent_prompt` entries, and older clients ignore `receipts`. An older agent ignores a `requestId` on `bash`, so a repeated command runs again there.
