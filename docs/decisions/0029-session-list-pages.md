# 0029 — The rail reads one page of sessions at a time

Date: 2026-12-03
Status: accepted

## Context

Opening a project meant loading and rendering every session of the account: `GET /api/sessions` answered all of them, and its stream answered a `snapshot` with the same list before carrying changes. An account with years of chats loaded and drew all of them to show the newest few, and the rail's project counts and search filtered the same full array in the browser.

## Decision

- **`GET /api/sessions` is a page of the rail**, newest first: `?scope=<project id|all>&q=<text>&archived=1&before=<cursor>&limit=<1..100>`. It answers `{ sessions, nextCursor, counts, archivedCount }`, where `nextCursor` is `null` on the last page. Live pages hold sessions that were prompted; archived pages hold every archived one. `q` matches a title or a directory, ignoring case.
- **The cursor is a row value**, `<updatedAt>:<createdAt>:<sessionId>` of the page's last row, and a page continues with `(updated_at, created_at, session_id) < (?, ?, ?)`. Migration 0014 adds three partial indexes over `cwd IS NOT NULL`, so a page and the counts are index seeks, not scans.
- **`counts` and `archivedCount` ride along with every page**: live sessions per project, and how many are archived, both read from a covering index. The scope picker shows what the account has, not what the page happens to hold.
- **The stream carries no snapshot.** Its first frame is `ready`; after it, only `upsert` and `remove`. Since the listener is registered before `ready` is written, a client that reads its first page after `ready` cannot miss a change between the page and the stream. A stream that comes back reads the first page again, so a change made while it was away is not lost; the pages already read below it stay.
- **The rail loads the next page as its end comes into view.** A new scope, a new search and opening the archive each start from their own first page; the archive is read on first open, not with the rail.
- **The client merges the page with what the stream changed meanwhile**: a session created while the page loaded is kept, not dropped by the older answer. Counts are re-read (one row is enough) after a change, rather than recomputed by hand.

## Consequences

- A session outside the newest page is not in the rail until the reader scrolls to it; the open session's title still heads the page.
- The search and the project counts are the server's, so they cover every session, not only the loaded ones. A session row's scope change (archive, restore) moves it between pages on the stream's word.
- Without a snapshot, a client that wants the list must read a page: the SDK's `sessions.list()` answers a page, and `watchList()` starts with `ready`.
- Rolling back is reverting the route, the store's `page`/`counts`, the stream's `ready` and migration 0014. An older client's `snapshot` frame would be unknown to this one.
