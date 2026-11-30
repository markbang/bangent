# 0015 — An attachment is sent in chunks, and resumes where it stopped

Date: 2026-11-30
Status: accepted
Extends: 0013 (attachments)

## Context

An attachment was one `multipart/form-data` POST: the whole file in one request. On the phone the owner mostly has one connection, and a 10 MB screenshot or PDF over it is the largest thing bangent sends. A request cut at 90% (a tunnel, a locked screen, a restart) sent all of it again, and the file only existed once the last byte had arrived: `AttachmentStore.save` wrote a whole buffer under a new id.

The bytes still land in the environment, not in the database: `<BANGENT_ATTACHMENTS_ROOT>/<sessionId>/<attachmentId>`, metadata in SQLite, exactly as 0013 has it. This ADR changes how the bytes travel, not where they end up.

## Decision

- **Three routes beside the one-shot POST**, under `/api/sessions/:id/attachments/uploads`. The one-shot POST stays: another client may still send a small file in one request.
  - `POST /api/sessions/:id/attachments/uploads` with `{ filename, mediaType, size }` opens an upload and answers `{ upload: { id, filename, mediaType, size, offset: 0 } }`. A size over the 10 MB limit is refused here, before a byte is written; a zero-byte file is saved at once and answered with its attachment.
  - `PATCH /api/sessions/:id/attachments/uploads/:uploadId` with the next bytes and `upload-offset` carries one chunk, at most 1 MB (`maxAttachmentChunkBytes`). It answers `202 { offset }` with the offset the next chunk starts at, or `201 { offset, attachment }` when that chunk completed the file: saving is the last chunk, not a fourth request.
  - `GET /api/sessions/:id/attachments/uploads/:uploadId` answers the current offset, which is what a client that lost its count resumes from. `DELETE` drops the upload.
- **The server's offset is the truth.** It is the part file's length, so a restart loses nothing: the row and `<sessionId>/.uploads/<uploadId>.part` outlive the process, and a resumed chunk lands in the same file. A chunk the server already has (`upload-offset` below the offset) is answered with the offset (or completes the upload if the part file already holds every byte), not written again, so a retry costs no bytes and duplicates nothing. A chunk from further ahead is refused with 409 and the offset to resume from.
- **The part file becomes the attachment.** The upload's id is the attachment's id: the completed part file is renamed into `<sessionId>/<uploadId>`, its attachment row inserted and its `attachment_uploads` row deleted in one transaction, so downloading needs no second id and a repeated final chunk finds the finished attachment and answers it rather than 404. A save that fails removes the file, as before.
- **Nothing is left behind.** Deleting a session removes its upload rows and part files with its directory; an upload nobody finished is dropped after 24 hours, when the next upload opens.
- **The browser resumes by itself** (`apps/web/src/chat/attachments-client.ts`): a 1 MB chunk at a time, five attempts with backoff, each retry asking the server where it stands. A connection lost mid-file shows nothing to the owner; the composer's error appears only when the server refuses the file or the attempts run out.
- **The wire stays in `packages/protocol`** (`paths.attachmentUploads`, `paths.attachmentUpload`, `AttachmentUpload`, `AttachmentChunkAnswer`), and `packages/sdk` gains `attachments.begin`, `uploadState`, `append` and `cancel`. `attachments.upload` remains the one-shot call.

## Measured

2026-11-30, Linux, Bun 1.4.5:

- `bun test packages/server/test/attachment-uploads.test.ts` — 10 tests: chunks, resume from the reported offset, repeated mid-file and final chunks, a chunk from ahead, a zero-byte file and blank filename fallback, a file over the limit, an oversized chunk and one past the declared size, cancel, an unknown or non-UUID or another session's upload, and a chunk appended through a reopened store.
- `bun test packages/server/test/attachment-store.test.ts` — a chunked upload leaves the same bytes, the same single file as `save`, and zero rows in `attachment_uploads`; a full part file left before completion finishes on final-chunk retry; a part file goes with its session; an expired upload is dropped across sessions when the next upload opens.
- `bun test apps/web/test/attachments-client.test.ts` — 7 tests: 1 MB chunking, mid-upload resume, lost final reply (404 on state), server crash after writing the last bytes before finalizing, empty file, 413 error formatting, oversize check.
- `bun run typecheck`, `bun scripts/check-server-boundary.ts` (`BOUNDARY_OK`), `bun test` (140 pass, 0 fail, 685 expect across 19 files), and `bun run build` all pass.
- Migration 0009 adds `attachment_uploads` (one row per open upload, cascade with its session, indexed by `session_id` and `created_at`). No existing row or file changes.

## Consequences

- A dropped connection costs one chunk, and the file no longer needs a whole buffer in the server's memory: 1 MB at a time, appended to disk.
- The part directory `<sessionId>/.uploads` sits inside the session's attachment directory and is never served: `get` accepts only a UUID file directly under `<sessionId>`. Removing a session removes it.
- An upload is per session, as an attachment is: continuing another session's upload answers 404.
- A client that gives up leaves a part file behind until 24 hours pass or its session goes; the disk cost is bounded by that window.
- Rolling back is reverting this change and deleting `attachment_uploads` (migration 0009) and any `.uploads` directories; uploaded attachments stay readable, since their ids and paths do not change.
