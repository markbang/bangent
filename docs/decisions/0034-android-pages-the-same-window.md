# 0034 — Android pages the same one window

Date: 2026-12-08
Status: accepted
Extends: 0032 (the transcript is one window), 0033 (the first screen is one small page)

## Context

The web moved to one window that reads ahead in both directions (0032). The Android client still paged with "Load earlier messages" and "Load missing messages" buttons. It showed a restored window above the tail with a gap between them. It restored a far position by reading backward to it. It reads every transcript page as `trace=summary`, which `?after=` refused.

## Decision

- **`?after=` pages `trace=summary` too.** The page starts at a cursor of the transcript revision (`traceEpoch`) and keeps the summary caps: 64 messages and the page byte budget. It never ends between a call and its results. A cursor of another revision gets 409.
- **The thread shows one window,** as on the web. A restored window that has not reached the tail is shown alone. "Scroll to bottom" leaves it for the tail, and so does sending.
- **A restore reads forward**, one summary page from the message before the saved one, without leading tool results.
- **Each end reads its next page when the reader is within a screen and a half of it** (`READ_AHEAD_SCREENS`, as on the web), once the thread has settled on its first position. Rows not yet laid out count at the height of those that are. Only one read runs at a time. A read happens again only when what is in reach or the read states change, so a page that does not move the reader is not read twice. A failed read shows "Could not load these messages." and Retry.
- **The bottom of a window shown alone is not followed,** and reaching it does not clear the saved position.

## Consequences

- No button pages the transcript on either client.
- The emulator QA no longer asserts that opening a session reads no history: a short newest page reads the page above it.
- Rolling back is reverting the Android change and the summary branch of `?after=`.
