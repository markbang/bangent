# 0028 — Model usage is recorded in the database and outlives its session

Date: 2026-12-03
Status: accepted

## Context

The composer's usage panel reads `getSessionStats()` from the session's live Pi, so it only ever describes one session, and a deleted session takes its usage with it. The owner wants to see usage across every session and project, by day, model and project, including sessions that have since been deleted.

Pi already writes every model call's usage into the session file: assistant replies, tool results and compaction or branch summaries that carry `usage`, and `usage` entries that extensions add. Pi's own stats count exactly these.

## Decision

- **One row per model call, in SQLite** (migration 0013, `usage`). A row stores the account, session, directory, kind, provider, model, time, the four token counts and the cost. It stores no prompt, reply or tool output.
- **A row's id is `<entry id>@<entry timestamp>`.** A fork or clone copies entries with both, so a call counts once however many sessions hold it. Entry ids alone are eight hex digits and would collide across a year of sessions.
- **Rows have no foreign key to `sessions`.** Deleting a session or a project leaves its history. The account is copied in when the row is written.
- **The session file is the source, read whole, written idempotently.** `SessionHosts.onSpent` fires when a run settles, when a compaction ends, and before a Pi closes. The last one covers deletion, the idle sweep and shutdown. `trackUsage` then inserts every call in the file with `INSERT OR IGNORE`, so a run that a restart cut short is counted the next time anything settles.
- **Sessions from before this change are read once.** The migration sets `usage_pending` on every session with a Pi file. At start the server parses those files with Pi's `parseSessionEntries` and clears the flag, in the background, oldest first.
- **`GET /api/usage?tz=<IANA zone>`** answers the 53 calendar weeks (Sunday first) that end this week in the reader's zone. It returns daily totals, totals by model and by project, and an overall total. SQL groups calls into 15-minute buckets; every zone's offset is a multiple of 15 minutes, so each bucket maps to exactly one local day.
- **`/usage`** shows the totals, a heatmap of tokens per day, and the two tables. The heatmap's five steps are `surface2` and `heat1`–`heat4` in the token manifest: Radix Green 6, 8, 11 and 12 in light mode, 5, 7, 9 and 11 in dark. Each step is darker (light) or brighter (dark) than the last.

## Consequences

- A summary or tool result names no model; it is put down to the model last used in the file.
- The heatmap and the totals cover the last 53 weeks. Older rows stay in the table but no page shows them yet.
- A session's newest calls reach the table when Pi settles, not as each reply streams; the composer's panel stays the live view.
- Usage spent outside a bangent session (the `pi` CLI on the same agent directory) is not counted.
