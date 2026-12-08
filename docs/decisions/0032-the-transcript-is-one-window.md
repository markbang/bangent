# 0032 — The transcript is one window that pages both ways

Date: 2026-12-08
Status: accepted; amended by 0033 (page budgets: the snapshot carries 32 KB, a cursor page 64 KB) and 0034 (`?after=` pages `trace=summary` too)

## Context

A session opens on a compact snapshot of its newest page (300 KB of messages) and reads older pages with `GET /api/sessions/:id/history?before=<cursor>`. On the web the reader asked for each older page with a "Load earlier messages" button. A saved reading position that lay before the snapshot was restored by reading backward to the saved message. The page then showed that window above the tail with a gap between them and a second button, "Load missing messages", to fill it a page at a time.

Three things were wrong with it. Scrolling stopped at a button. Two lists and a gap were a state the reader had to understand. A restored window ended at the saved message, so the reader had nothing below them and the restore could not scroll to its own position when the window was short.

## Decision

- **`GET /api/sessions/:id/history?after=<cursor>` reads forward.** It answers `{ messages, after }`, the page that starts at the cursor's Pi index: within the same byte budget, never ending between a tool call and its result, with `after` `null` once the page reaches the newest message. It takes `compact=1` and `traceEpoch` as `?before=` does; the cursor's epoch must be the live one (409 otherwise); `trace=summary` is refused (400), since summary pages backward only.
- **The page shows one window.** It is the live tail, or a restored window, never both. A restored window that has not reached the tail is shown alone, with the jump to latest. Leaving it (the jump, a send, or a replaced transcript) drops it for the tail.
- **A restore reads forward**, one compact page from the message before the saved one. The reader has the conversation below them. The start of that window is then within reach, so a second read, backward, follows at once and gives the reader context above; a far restore costs two pages, the second after the reader already sees their place. A window from memory keeps everything it had from just above the saved message onward.
- **Each end of the window reads its next page by itself**, when the reader is within one and a half screens of it (an `IntersectionObserver` on the scroller, checked against the geometry before reading). The start reads with `?before=` and keeps whatever is on screen still. It measures what to keep just before the page lands, since the reader may have scrolled meanwhile. The end of a restored window reads with `?after=` until it meets the tail and joins it. An end reads once per position, one end at a time, not while a restore or a search is in progress. A failed read shows "Could not load these messages." and Retry; it does not try again by itself.
- **While a restored window is shown alone, its bottom is not followed.** The scroll state cannot pin there, so live output or a page landing below cannot pull the reader down, and reaching it does not clear the saved position.

## Consequences

- No button pages the transcript. A short tail fills itself upward until the reader has a screen and a half of context above.
- The Android client still pages with buttons and the gap. It moves to this model in its own change; the `?after=` read is there for it.
- Rolling back is reverting the client and the `?after=` branch of the history route. Clients that do not send `?after=` see no change.
