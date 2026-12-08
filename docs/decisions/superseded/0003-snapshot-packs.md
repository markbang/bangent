# 0003 — Snapshot packs

Date: 2026-11-27
Status: superseded by 0013

## Context

The runtime budget (`docs/design/runtime.md` §6.1) is a checkpoint p50 of at most 150 ms for a project of 10,000 files with the default exclusions, first and repeat. With one snapshot file per included file, a first checkpoint on ext4 measured 0.133–0.200 s. Creating 1,000 snapshot files and one `syncfs` cost 124 ms by themselves [M4]. Flushing each file instead costs 0.93–2.9 s, and skipping the flush would break crash safety.

## Decision

- Included files up to 1 MiB are written into one pack per checkpoint, `<data>/store/<workspace>/packs/<seq>`. The manifest records `blob: { pack, offset }` for each; the length is the file's size.
- A file whose SHA-256 is already referenced by the previous manifest, or already in the current pack, reuses that blob. A repeat checkpoint writes only the bytes of changed files.
- Larger files keep the per-file tiers in `<seq>/tree/`: reflink, hardlink between snapshots, copy.
- Durability is an `fsync` of exactly what was written: `fdatasync` of the pack, `fsync` of the `packs` directory, the manifest, the snapshot directory and the store directory. No `syncfs`.
- A checkpoint still exists if and only if its SQLite row exists. A pack without a committed manifest that references it is deleted at startup or by gc.
- gc deletes a pack only when no committed, in-use (pinned) or pending `before-rewind` snapshot references it. If a committed manifest cannot be read, it deletes no pack of that workspace.
- Version 1 manifests, from before packs, list no `blob` and are read from `tree/`.

## Consequences

- The 10k-with-exclusions case measured 0.083–0.093 s first and 0.067–0.078 s repeat on ext4 [M5].
- Packs are written by the runtime from bytes it read, and created read-only; no workspace inode is ever in the store.
- Packs are reclaimed whole. A pack in which one referenced file remains is kept in full until that file is no longer referenced; compaction is not in v0.
- Small files lose the reflink tier. For files up to 1 MiB the bytes are written to the pack even where reflink is available.
