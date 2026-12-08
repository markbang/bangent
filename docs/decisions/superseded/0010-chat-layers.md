# 0010 — A layer per chat over the main folder

Date: 2026-11-29
Status: superseded by 0013

## Context

0009 gave every chat a folder of its own, so no chat worked on the project in the main folder, and two chats could not work on one project. The model wanted is LayerFS's (`https://github.com/Ephemeral-AI-Lab/layerfs`), taken as a reference, not a dependency: the main folder is the shared base, each chat writes to a layer of its own over it, chats run side by side, and a chat's changes reach the main folder only when they are applied. LayerFS brings its own store, a Rust daemon and Docker Sandboxes to run commands. bangent keeps running commands like the `pi` CLI (0001, local-first amendment): as the user, at the project's path, on the user's machine.

## Decision

- **Layout.** The main folder (`BANGENT_WORKSPACE_ROOT`) is the project: the user's files, `AGENTS.md`, `.pi/` and `.agents/` (0009). bangent keeps nothing there. Under the server's data directory:

  ```
  agent/                   Pi's agent directory (0008): models.json, settings.json, auth.json
  layers/<chat>/upper/     the chat's changes, in overlayfs' upper-directory format
  layers/<chat>/base.json  main's version of each path the chat changed, from when it first changed it
  layers/<chat>.work/      overlayfs' work directory
  ```

  Pi's agent directory is not the main folder's `.pi/`, because Pi runs in the main folder, where `.pi/` is the project's own (`pi docs/configuration.md`). One directory cannot be both.
- **A command sees the main folder through its chat's layer.** Each command runs in a new user and mount namespace (`unshare --user --map-current-user --keep-caps --mount`). There, an overlay is mounted on the main folder's own path: `lowerdir` is the main folder, `upperdir` the layer, with `userxattr`. Then `setpriv` drops every capability and execs the command.
  - The command runs as the user, with the user's environment, at the path it would have without bangent.
  - What it writes or deletes lands in the layer, deletions as overlayfs whiteouts. The main folder does not change.
  - The mount ends with the command.

  Measured on Debian 13 (Linux 6.12, util-linux 2.41):
  - Over 10 runs, `/bin/true` on a layer took 10–12 ms from spawn to exit.
  - In a command, `pwd` is the main folder's path, `id -u` is the user's, and `CapEff` is 0 (`apps/web/test/layer/layer.test.ts`).
- **The file tools read and write the same view without a mount.** `read`, `write` and `edit` resolve a path by overlayfs' rules in the server:
  - the layer's entry hides main's, and a whiteout hides it;
  - an opaque directory hides main's directory under it.

  They write into the layer, copying directories up, through a temporary file and a rename as before. The server makes whiteouts (`mknod` 0/0) and opaque directories (`user.overlay.opaque`) itself; Linux allows both to an unprivileged process. A write waits its turn among the chat's commands, so it never changes a mounted layer.
- **Pi runs in the main folder.** The agent host's working directory is the main folder, outside any mount. So Pi reads the main folder's `AGENTS.md`, `.pi/` and `.agents/skills` as the CLI does there. A chat's own change to one of those files reaches Pi only once it is applied to main.
- **Checkpoints are of the layer.** The chat's Workspace (0003) is `layers/<chat>`, so `upper/` and `base.json` are checkpointed and rewound together, as before, around every command. Snapshots keep whiteouts and opaque directories (manifest version 3).
- **Changes, apply, discard.**
  - **List.** `GET /api/sessions/:id/changes` lists what the chat added, changed or deleted against the main folder now. An entry is a file, a link, or a whole directory where the chat created it or replaced main's.
  - **Conflicts.** `conflict` marks a path main changed since the chat first did, compared against `base.json`:
    - a file by content hash and mode;
    - a link by its target;
    - a directory by every entry's path, type, mode, size and mtime.

    A path that main changed while the chat's command ran counts as changed.
  - **Apply.** `POST …/changes/apply` `{ paths?, overwrite? }` lands the named changes in the main folder and takes them out of the layer; by default it applies all of them.
    - A conflict without `overwrite` answers 409 with the conflicts and changes nothing.
    - Each path lands with one rename, or a `RENAME_EXCHANGE` for a directory, behind a journal beside the layer. A stopped server finishes or drops that path on its next start.
  - **Discard.** `POST …/changes/discard` `{ paths? }` takes changes out of the layer and leaves main as it is.
  - **Locking.** An apply holds the main folder alone. It waits for running commands to end, because changing a mounted overlay's lower directory is undefined (Linux `Documentation/filesystems/overlayfs.rst`). Commands that start meanwhile wait for the apply.
  - **Busy chats.** A chat that is answering answers 409 to an apply or a discard.
- **The chat page** shows `N changes` above the composer. Opened, it lists the paths in mono with Apply and Discard. Where main changed a path too, the paths are in ember and the buttons become Keep mine (apply with `overwrite`) and Keep main's (discard those paths).
- **Startup probes it.** At start the server mounts a test layer over the main folder. A write must land in the layer and not in main, and the server must be able to make a whiteout and an opaque directory. When the probe fails, Pi is `unavailable` with the reason and the fix, and no chat runs. Chats made before keep their own folders, because the root the runtime recorded wins.

## Consequences

- **Host requirements.** Chats need Linux 5.11 or later with unprivileged user namespaces.
  - Ubuntu 23.10 and later restrict those namespaces through AppArmor (`kernel.apparmor_restrict_unprivileged_userns`).
  - Docker's default seccomp profile refuses `unshare`, and its default AppArmor profile refuses `mount`. So `deploy/docker-compose.yml` runs the container with `seccomp=unconfined` and `apparmor=unconfined`, which loosens the container's own confinement. Not yet run in Docker.
- **Inside a command.** Files of other users show as `nobody`, and set-user-ID programs such as `sudo` do not raise privileges, because only the user is mapped into the namespace. Everything else is the user's machine: the network, the processes and every other path.
- **Not isolation.** The layer is a view: a command can still read and write outside the main folder as the user (0001).
- **What a run sees of main.** A command sees main as it was when the command started, and an apply waits for the command to end. Pi's own context files and skills are main's.
- **`.git`.** It is a path like any other: a chat's git commands change the layer's copy, which is listed and applied file by file with the same conflict check. Checkpoints still never keep it (`docs/design/runtime.md` §3.5).
- **Granularity.** Changes are per path. When two chats change one file, that is a conflict, settled by choosing a side, not by a line merge.
- **Cleanup.** Deleting a chat leaves its layer, as it left its folder before.
