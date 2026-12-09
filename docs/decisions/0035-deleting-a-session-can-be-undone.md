# 0035 — Deleting a session can be undone

Date: 2026-12-09
Status: accepted

## Context

Deleting a session asked "Delete this chat?" and then removed Pi's session file at once. The confirmation stopped every delete to guard the rare mistake, and it guarded nothing once answered. An Undo is the better guard, but only if the server can actually undo: a client that waits before sending the delete loses it when the tab closes, and the other client never learns of it.

## Decision

- **`DELETE /api/sessions/:id` hides the session at once.** It stops the session's Pi and marks the row deleted; every list, count, snapshot and shared link treats it as gone.
- **`POST /api/sessions/:id/restore` brings it back** while its restore window is open: 30 seconds, longer than any client shows its Undo. After that it answers 404.
- **When the window closes the agent removes** the row, Pi's session file and the attachments. Windows still open when the agent stopped close on its next start, so a restart neither loses a removal nor shortens a window.
- **Clients delete without asking** and offer Undo where the confirmation used to be: inline above the composer on the web, a snackbar on Android.
- **Deleting a project still asks for its name.** It removes the project's directory, which nothing can restore.

## Consequences

- A deleted session's transcript stays on disk for up to 30 seconds.
- Deleting a session that is working ends its run. Undo brings back the conversation up to where it stopped, not the run.
- Restore is new on the server, so the server ships before a client that offers Undo; an older server answers it with 404.
- Deleting the sessions of a project removes them at once, deleted ones included.
- Rolling back is reverting the route change; rows already marked deleted are then purged by nothing, so purge them by hand.
