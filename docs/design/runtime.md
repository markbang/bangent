# Local runtime

Date: 2026-11-27
Status: proposed design for v0, local-first (ADR 0001, amendment of 2026-11-27). No implementation exists.

The runtime runs a personal agent's commands on the user's own computer, in the user's own project directory, as the user. It has two parts with one job each:

- **Workspace**: state. It binds to the real project directory and owns checkpoint, restore, rewind, history, gc and snapshot verification.
- **Executor**: execution. It starts a command, streams stdout and stderr, feeds stdin, cancels, enforces the timeout and resource limits, and validates the working directory.

Approval is neither. It belongs to the product and gates `Executor.start` (§8).

Citations: `[R…]` is an official manual page, kernel or systemd document, or Apple or Microsoft document (§14.1). `[L…]` is a local check (§14.2). `[M1]` is the snapshot measurement (§6). Statements without a citation are design decisions.

---

## 1. Scope

v0:

- One Workspace implementation: directory snapshots of the real project directory, the same on Linux, macOS and Windows.
- One Executor implementation: `local`.
- One user, one computer, one runtime process per data directory.

Not in v0: an isolated executor of any kind, bwrap or `sandbox-exec` setup, containers, VMs, E2B, images, templates, tool catalogs, package installation, credential profiles, secret injection, overlay filesystems, namespace-only views, whole-machine rollback.

---

## 2. Shape

```text
browser ── Bun server (Hono /api)
             └─ Session (one per conversation)
                  ├─ approval gate (product) ── decides whether start may be called
                  ├─ Workspace ── project directory + checkpoint store
                  └─ Executor: local ── start(spec) → Command
```

- The runtime is a library in the server process. It opens no listener.
- One runtime process owns one data directory, enforced by an exclusive lock on `<data>/runtime.lock`: `flock(2)` with `LOCK_EX|LOCK_NB` on Linux and macOS [R10], `LockFileEx` with `LOCKFILE_EXCLUSIVE_LOCK|LOCKFILE_FAIL_IMMEDIATELY` on Windows [R26]. A second process fails with `runtime already running (pid N)`.
- The Session is the only code that calls both Workspace and Executor. It tells the Workspace when commands are running (§5.5). Neither interface refers to the other's types.

---

## 3. Workspace

### 3.1 Interface

```ts
type WorkspaceId = string                    // [a-z0-9-]{1,63}

interface Workspace {
  probe(projectRoot: string): Promise<WorkspaceProbe>
  bind(id: WorkspaceId, projectRoot: string, holder: SessionId): Promise<Binding>
  checkpoint(b: Binding, reason: CheckpointReason): Promise<HistoryEntry>
  restore(b: Binding, seq: number, paths: string[]): Promise<HistoryEntry>
  rewind(b: Binding, seq: number): Promise<HistoryEntry>
  history(id: WorkspaceId): Promise<HistoryEntry[]>
  verify(id: WorkspaceId, seq: number): Promise<VerifyReport>
  gc(policy: GcPolicy): Promise<GcReport>
  forget(id: WorkspaceId): Promise<void>     // deletes history; never touches the project directory
}

interface WorkspaceProbe {
  tier: 'reflink' | 'hardlink' | 'copy'      // §5.1
  sameFilesystem: boolean                    // project root and checkpoint store
  atomicSwitch: 'exchange' | 'two-step'      // §5.4
  parentWritable: boolean                    // rewind needs the project's parent directory
}

interface Binding {
  readonly workspace: WorkspaceId
  readonly root: string                      // absolute, canonical project root
  readonly holder: SessionId
  setCommandsRunning(running: boolean): void // called by the Session
  release(): Promise<void>
}

type CheckpointReason = 'turn-end' | 'before-approved-command' | 'before-rewind' | 'manual'

interface HistoryEntry {
  workspace: WorkspaceId
  seq: number
  kind: 'checkpoint' | 'restore' | 'rewind'
  reason?: CheckpointReason
  from?: number                              // for restore and rewind: the source seq
  tier: 'reflink' | 'hardlink' | 'copy'
  files: number
  bytesCopied: number
  durationMs: number
  skipped: { path: string; kind: 'socket' | 'fifo' | 'device' | 'reparse-point' }[]
  createdAt: string
}

interface VerifyReport { seq: number; ok: boolean; mismatched: string[]; missing: string[] }
interface GcPolicy { keepPerWorkspace: number }            // default 20
```

### 3.2 Behaviour and failures

| Operation | Precondition | Result | Failures |
| --- | --- | --- | --- |
| `bind` | project root exists, is a directory, is not inside the data directory, and no other session holds this workspace | a Binding; the workspace row records the canonical root | `not_a_directory`, `workspace_busy` (names the holder), `root_changed` (an existing workspace id bound to a different path) |
| `checkpoint` | no command running in the session | new history entry with a snapshot and manifest | `commands_running`, `workspace_unstable` (§5.3), `checkpoint_failed` (disk, permissions) |
| `restore` | no command running; `seq` is a checkpoint | the listed paths replaced from that checkpoint, each by its own atomic rename; a `restore` entry appended | `commands_running`, `checkpoint_corrupt`, `path_outside_project` |
| `rewind` | no command running; parent of the root writable | a `before-rewind` checkpoint, then the whole tree switched to checkpoint `seq` (§5.4); a `rewind` entry appended | `commands_running`, `checkpoint_corrupt`, `parent_not_writable`, `switch_failed` (open handles on Windows) |
| `verify` | — | every file in the snapshot re-hashed against its manifest | never modifies anything |
| `gc` | — | deletes snapshots outside the policy | never deletes a snapshot that a running restore, rewind or verify uses |
| `forget` | not bound | history and snapshots deleted | `workspace_bound` |

History is append-only. Rewind and restore never delete newer checkpoints.

### 3.3 Checkpoint boundary

A checkpoint contains only what is inside the project root:

| Included | Not included |
| --- | --- |
| regular files (bytes), directories, symlinks (as links; targets are not followed) | `~/.npm`, `~/.cache`, `~/.cargo`, and every other cache outside the project |
| permission bits (`st_mode & 0o777`; on Windows the read-only attribute) | global installs (`npm -g`, `pip --user`, Homebrew, system packages) |
| modification time | `~/.config`, dotfiles and credentials anywhere outside the project |
| | shell history, environment variables, running processes, open ports, network state |
| | external databases and services (Postgres, Redis, Docker volumes, cloud resources) |
| | ownership, xattrs, ACLs, Windows alternate data streams, hard-link groups (each name is stored as its own file) |

Sockets, FIFOs, devices and Windows reparse points other than symlinks are skipped and listed in `skipped`.

A database file inside the project (SQLite, LevelDB, a data directory) is captured as bytes. Those bytes are consistent only if nothing had the database open for writing during the checkpoint. A checkpoint is never transactionally consistent with a database, and rewinding a database file does not undo anything the database already sent elsewhere.

Restore and rewind change the project tree and nothing else. They never roll back the machine.

---

## 4. Executor

### 4.1 Interface

```ts
interface Executor {
  readonly kind: 'local'                     // future isolated kinds: §10
  probe(): Promise<ExecutorProbe>
  start(spec: CommandSpec): Promise<Command>
}

interface ExecutorProbe {
  shell: string                              // what start will use (§7.1)
  limits: { [K in keyof Limits]: 'enforced' | 'unavailable' }
}

interface CommandSpec {
  command: string                            // passed to the user's shell as one argument
  projectRoot: string                        // from the Binding
  cwd: string                                // relative to projectRoot; '' is the root
  stdin: 'pipe' | 'closed'
  limits: Limits
}

interface Limits {
  wallTimeoutMs: number                      // required; 0 = none
  cpuSeconds?: number
  memoryBytes?: number
}

interface Command {
  readonly id: string
  readonly pid: number
  readonly stdout: ReadableStream<Uint8Array>
  readonly stderr: ReadableStream<Uint8Array>
  writeStdin(data: Uint8Array): Promise<void>
  closeStdin(): Promise<void>
  cancel(): Promise<void>                    // idempotent
  readonly exit: Promise<Exit>
}

type Exit =
  | { kind: 'exited'; code: number }
  | { kind: 'signaled'; signal: string }
  | { kind: 'timeout' }
  | { kind: 'cancelled' }
  | { kind: 'limit'; limit: 'cpu' | 'memory' }
  | { kind: 'lost' }                         // the server restarted while it ran (§9)
```

There is no approval method, no environment parameter and no credential parameter.

### 4.2 Behaviour and failures

- **Start** resolves once the process exists. Failures, before anything runs: `cwd_outside_project`, `cwd_not_directory`, `limit_unavailable` (names the limit), `spawn_failed` (errno or Win32 error).
- **Working directory.** `cwd` is normalised. An absolute path, or `..` segments that leave the root, fail with `cwd_outside_project`. The resolved directory, after following symlinks, must lie inside the canonical project root. This fixes where the command starts, not where it can go (§7.1).
- **Streams.** stdout and stderr are separate byte streams with back-pressure. A consumer that stops reading eventually blocks the command on a full pipe.
- **stdin.** `'pipe'`: bytes in order, `closeStdin` sends EOF. `'closed'`: the null device.
- **Timeout.** Runs from start. At expiry the tree is terminated (§7.2) and `exit` is `timeout`.
- **Cancel.** Terminates the tree; `exit` is `cancelled`; a second call is a no-op.
- **Limits.** A requested limit is enforced or the start fails with `limit_unavailable` (§7.3). A limit is never silently dropped.
- **Exit precedence.** Cancel, then timeout, then limit, then natural exit; the first recorded wins.

---

## 5. Snapshot design

### 5.1 Tiers

For every regular file, a checkpoint picks the first tier that is safe and available:

1. **Reflink.** A copy-on-write clone: the snapshot shares storage with the workspace file, and a later write to either stays private to the file written [R3] [R11] [R23]. Safe for writable files. Requires that the checkpoint store be on the same filesystem as the project [R3] [R11] [R23] and that the filesystem support it (Linux: `FICLONE`, `EOPNOTSUPP` where unsupported [R3]; macOS: `clonefile(2)` on APFS, files only [R11]; Windows: block cloning on ReFS, including Dev Drive, natively in copy operations from Windows 11 24H2 [R23] [R24]).
2. **Hardlink, between snapshots only.** If the file is unchanged since the previous checkpoint (§5.2), the new snapshot links to the previous snapshot's inode. The workspace file is never linked.
3. **Copy.** Otherwise, a full copy.

**A hardlink never connects a workspace inode to a snapshot.** A hard link is the same inode under two names, so an in-place write to the workspace file changes the snapshot too. Reproduced: after `cp -al ws snap` and `echo two >> ws/a`, `snap/a` contains `two` [L2]. Tools that save by writing a new file and renaming it would not show this, but in-place writers (shell `>>`, many build tools, databases) would, and the runtime cannot know which kind will touch a file. Links between two snapshots are safe because nothing writes snapshot files: they are created read-only, the store directory is private to the runtime (0700), and `verify` detects any change (§5.3). Windows supports hard links on NTFS but not on ReFS [R21], so on ReFS tier 2 is unavailable and tier 1 is used instead.

**Restore and rewind never hardlink.** They materialise from a snapshot into the project by reflink, or by copy. A hardlink there would let the next workspace write change history.

Where reflink is unavailable, there is no block-level deduplication: each changed file is stored in full, and unchanged files are shared only through tier 2. Without tier 2 either (a store on a different filesystem from the project, or ReFS without reflink), every checkpoint is a full copy.

### 5.2 Checkpoint

Layout: `<data>/store/<workspace>/<seq>/tree/` plus `<seq>/manifest.json`.

1. The Session has confirmed no command is running and holds the workspace's operation lock; `Executor.start` for this session is refused with `checkpoint_in_progress` until the lock is released (§9.3).
2. Walk the project root without following symlinks. For each entry, record `path`, `type`, `mode`, `size`, `mtimeNs`, the change time (`st_ctime` on Linux and macOS, which changes on every write and metadata change [R4]; `ChangeTime` on Windows [R22]) and the file id.
3. Into `<seq>.tmp/tree/`: for each regular file, if size, modification time, change time and file id equal the previous manifest's entry, take tier 2 (or tier 1 if that is the probed tier); otherwise tier 1 or 3, and compute its SHA-256 while copying. Unchanged files inherit the previous hash. Symlinks are recreated as links with their target text.
4. Stability pass (§5.3).
5. Write `manifest.json` (entries in byte order of path, with hashes), `fsync` it and the tree files written by copy, rename `<seq>.tmp` to `<seq>`, `fsync` the store directory [R1] [R2]. On macOS use `F_FULLFSYNC`, because `fsync(2)` there does not ask the drive to flush its cache [R13]; on Windows `FlushFileBuffers` [R20].
6. Commit: one SQLite transaction (WAL, `synchronous=FULL`) appends the history entry. A checkpoint exists if and only if this row exists.

### 5.3 Verification

- **Stability.** Other programs can write the project while a checkpoint runs (the user's editor, a watcher, a sync client). After step 3, every entry is stat-ed again. If anything changed, the checkpoint is discarded and retried, up to three times, then fails with `workspace_unstable`. A change that is made and reverted between the two passes is not detected.
- **Snapshot integrity.** `verify` re-hashes every file of a snapshot against its manifest and reports mismatches and missing files. It runs on demand and on the target snapshot before every rewind and restore; a mismatch fails the operation with `checkpoint_corrupt` and changes nothing.

### 5.4 Rewind: atomic directory switch

The project root is replaced as a whole, so that an observer sees either the old tree or the new one.

1. Verify the target snapshot (§5.3).
2. Checkpoint the current tree (`before-rewind`), so the rewind can itself be undone.
3. Materialise the target into a sibling of the root, `<parent>/.<name>.rewind-<seq>`, by reflink or copy. A sibling is needed because a rename only works within one filesystem.
4. Record an intent row in SQLite: `{workspace, root, staging, old, phase: 'staged'}`.
5. Switch:
   - Linux: `renameat2(RENAME_EXCHANGE)` swaps the two directories atomically [R1].
   - macOS: `renamex_np(RENAME_SWAP)` where the volume supports it [R12].
   - Otherwise, and always on Windows, where `MoveFileEx` cannot replace an existing directory [R19]: rename the root to `<parent>/.<name>.old-<seq>`, set the intent phase to `moved-old`, then rename the staging directory to the root.
6. Commit: append the `rewind` entry, delete the intent row, delete the old tree.

Effects the user sees: programs with a working directory or open files in the old tree (shells, editors, dev servers) keep pointing at the old inodes and must reopen the project. On Windows, an open handle anywhere inside the root makes the rename fail; the rewind then stops with `switch_failed`, removes the staging directory, and leaves the project unchanged.

`restore(seq, paths)` replaces individual paths instead: each is materialised next to its target and renamed over it. It is atomic per path, not across paths.

### 5.5 One writer

- A workspace has at most one holder session: `workspace_bindings(workspace PRIMARY KEY, session)` in SQLite. A second `bind` fails at once with `workspace_busy`; it does not queue.
- Within one session, commands may run concurrently; they count as one writer.
- The user is always a second, uncoordinated writer of the same directory. §5.3 is the defence; it is a detection, not a lock.

---

## 6. Trade-off: snapshot cost is per file

A directory snapshot visits every file on every checkpoint, so its time grows with the number of files in the project, not with the size of the change. Reflink and hardlink make each file cheap, but not free; copy adds the bytes. A project with a large `node_modules` or `.git` pays for those files at every checkpoint, even when the agent changed one line.

Measured [M1]:

| Files | Hardlink (`cp -al`) | Copy (`cp -a`) |
| --- | --- | --- |
| 1,000 | 0.050 s | 0.107 s |
| 10,000 | 0.439 s | 0.972 s |

1 KiB files, ext4, Linux 6.12. Both columns grow roughly tenfold with ten times the files. `cp --reflink=always` failed on this host with `Operation not supported` (also reproduced on tmpfs [L1]), so the reflink tier, which is the preferred one, has not been measured; it must be measured on APFS, on ReFS and on a reflink-capable Linux filesystem before the checkpoint cadence is fixed. The hardlink column is the cost of linking a tree; in this design it applies only between snapshots (§5.1), never to writable workspace files. A real checkpoint also stats every file twice (§5.3) and hashes every changed file.

Where reflink is unavailable, disk usage is not deduplicated at block level: unchanged files are shared between snapshots by hardlink, and every changed file is stored again in full.

---

## 7. `local` executor

### 7.1 Environment

- The command runs as the user, with the server's environment unchanged: the user's `PATH`, `HOME`, user identity and logged-in state (agent sockets, keychains, CLI logins in the home directory). The runtime adds and removes nothing. If the server runs under a service manager instead of the user's session, whatever that session would have provided is missing; that is the user's setup.
- Shell: on Linux and macOS, `$SHELL -l -c <command>` (the user's login shell; `/bin/sh` if `$SHELL` is unset); on Windows, `%ComSpec% /d /s /c <command>`.
- The working directory starts at the project root, or at `cwd` inside it. There is no isolation: the command can `cd` anywhere and touch anything the user can.
- Tool installation is the user's job. The runtime installs nothing and has no tool catalog.

### 7.2 Process tree termination

- Linux: the command starts in a new session and process group through `setpriv --pdeathsig KILL` [R8], so it dies if the server dies. Termination sends `SIGTERM` to the group (`kill(2)` with `-pgid` [R9]), waits 2 s, then `SIGKILL`.
- macOS: new process group; same signals [R15]. There is no parent-death signal; leftovers are terminated at the next start (§9).
- Windows: the process is created suspended, assigned to a new Job Object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, then resumed; termination is `TerminateJobObject`, and the job also ends if the server crashes [R16] [R17]. Children join the job by default; processes created through `Win32_Process.Create` or allowed to break away do not [R16].
- A process that creates its own session or process group escapes group termination on Linux and macOS. On Linux, when the command runs in a delegated cgroup (§7.3), `cgroup.kill` ends the whole cgroup instead [R6].

### 7.3 Limits

| Limit | Linux | macOS | Windows |
| --- | --- | --- | --- |
| `wallTimeoutMs` | timer + tree termination | same | same |
| `cpuSeconds` | `RLIMIT_CPU`, soft = hard; per process, inherited by children, so a tree can exceed it in total [R5] | `RLIMIT_CPU` [R14], same caveat | `JOB_OBJECT_LIMIT_PROCESS_TIME`, user-mode time per process [R17] |
| `memoryBytes` | `memory.max` in a cgroup delegated by systemd (`MemoryMax=`, `Delegate=`) [R6] [R7]; `unavailable` without one. Not `RLIMIT_AS`, which caps address space, not use [R5]. | `unavailable`: macOS documents no `RLIMIT_AS`, and `RLIMIT_RSS` is only a preference [R14] | `JobMemoryLimit` [R18] |

Delegated cgroups were not available in the shell used for the local checks [L3]; on such a host `memoryBytes` is reported `unavailable`.

---

## 8. Approval

Approval belongs to the product and gates `start`. The Executor never sees it.

- Before calling `start`, the product inspects the command. If it matches the destructive list, the product shows the existing inline approval row in the conversation: the exact command, its working directory, and the reason it was flagged. Enter approves; Escape rejects.
- Examples that always require approval:
  - `rm -rf` (and `rm -r` / `-f` combinations) on any path;
  - `git push --force`, `git push -f`, `--force-with-lease`;
  - writes outside `$HOME`: `sudo`, redirections or copy/move targets that resolve outside `$HOME`, package-manager commands that write system locations.
- Approval is per command: one approval covers one `start` with that exact command string and working directory, once. There is no "always allow" in v0.
- Rejected: the command is not started. The agent receives a tool result saying the user rejected it.
- Approved and the command affects the project: the Session takes a `before-approved-command` checkpoint first. Effects outside the project are not covered (§3.3).
- **Static inspection has false negatives.** It cannot see through `bash -c "$(echo … | base64 -d)"`, variables, aliases and functions, scripts that run `rm` internally, `find … -delete`, `npm run clean`, `make`, or a program that deletes files itself. Approval is a guardrail against obvious mistakes, not security.

---

## 9. Lifecycle and recovery

### 9.1 Session

| Event | Effect |
| --- | --- |
| open | `bind` the workspace |
| agent turn ends with no command running | `checkpoint('turn-end')` |
| close | cancel running commands; checkpoint; `release` |
| delete | close, then `forget` the workspace history. The project directory is never deleted. |

There is no pause that freezes processes. A session left alone keeps its binding; its commands run until they exit, time out or are cancelled.

### 9.2 Crash recovery

At startup, before any session opens:

1. Take the runtime lock (§2).
2. Delete `<data>/store/*/*.tmp/`: an unfinished checkpoint, never adopted. Its manifest row does not exist (§5.2).
3. For each command record without an exit: if a process with the recorded pid and start time still exists, terminate its group (Linux, macOS); on Windows its job closed with the old server. Record `lost`. Commands are never resumed or replayed; the record holds no command text or environment.
4. Resolve each rewind intent:
   - `staged` (switch not done): the project is untouched; delete the staging directory.
   - `moved-old` (root renamed away, staging not yet in place): if the root path is absent and staging is complete, rename staging to the root; otherwise rename the old tree back. Then delete the leftover directory.
   - After an exchange (Linux, macOS), a crash before the commit leaves either the old or the new tree at the root; the intent row records which by comparing the root's file id with the staging directory's.
5. Bindings survive; the session reopens on its project.

The project directory itself is never adopted from a half-finished operation: either the commit row exists, or the intent is rolled forward or back to a complete tree.

### 9.3 Checkpoint versus new commands

**Checkpoint rejects new commands; it does not queue them.** While a checkpoint, restore or rewind runs, `start` in that session fails with `checkpoint_in_progress`. A queue would hold commands behind a full-tree walk whose duration grows with file count (§6), and a caller that timed out would not know whether its command later ran. The caller retries.

### 9.4 Crash windows

| Crash during | State after restart | Recovery |
| --- | --- | --- |
| snapshot written to `<seq>.tmp` | partial `.tmp` | deleted |
| after the rename to `<seq>`, before the commit | complete directory, no history row | not adopted; deleted by gc |
| after the commit | committed | normal |
| rewind, before the switch | staging exists, project untouched | staging deleted |
| rewind, two-step, between the renames | root absent | finished from staging if complete, else rolled back |
| rewind, after the switch, before the commit | new tree in place, no `rewind` row | completed: the row is appended, the old tree deleted |

---

## 10. Future: isolated executor

A later `Executor` kind may run commands in an isolated execution environment: bwrap on Linux, `sandbox-exec` on macOS, or E2B. The interface keeps room for it: `kind` is open, `start` takes a spec with no local assumptions, and `probe` can report a different boundary. Nothing about it is specified for v0. `sandboxed` is absent on macOS for now.

---

## 11. Threat model

Local mode trusts the user's environment and does not promise isolation from untrusted code; a future isolated Executor (bwrap/sandbox-exec) or E2B is where that boundary would live, and v0 keeps the interface open for it.

---

## 12. Decisions

1. **Host execution is allowed, in two modes.** `local` is the trusted mode: the user's environment, the working directory in the project workspace, destructive actions through approval. `sandboxed` or `remote` is the mode for untrusted code and has no v0 implementation. `AGENTS.md` and ADR 0001 record this.
2. **macOS `sandbox-exec` is not in v0.** Its manual page marks it deprecated [R25], and it cannot be verified in CI, so shipping it would give a false sense of safety. macOS provides `local` only in v0; `sandboxed` is absent on macOS for now.
3. **No overlay, no namespace-only workspace.** The workspace is the real project directory, which the user can always see. Checkpoints are directory snapshots (reflink, then hardlink between snapshots, then copy); rewind is an atomic directory switch. This is the same on Linux, macOS and Windows. The cost is that snapshot time scales with file count, not change size (§6).

---

## 13. Tests

Following `AGENTS.md`: unit tests for manifests, tier choice, the intent state machine and approval matching; integration tests through the Hono app with a temporary project directory and a fake executor; platform tests with the real `local` executor, nightly on Linux, macOS and Windows.

| # | Scenario | Pass condition |
| --- | --- | --- |
| T1 | Environment inheritance | a command prints `PATH`, `HOME`, the user id and a marker variable set in the server's environment; all equal the server's; no variable added or removed |
| T2 | cwd validation | `''` starts at the project root; `src` starts in it; `../x`, an absolute path and a symlink pointing outside fail with `cwd_outside_project`; nothing ran |
| T3 | Timeout cleanup | a command that forks a grandchild and sleeps ends at `wallTimeoutMs`; no process of the tree remains; `exit` is `timeout` |
| T4 | Cancel cleanup | same tree, `cancel()`; no process remains; a second cancel is a no-op; `exit` is `cancelled` |
| T5 | Checkpoint project files | files, directories, modes and modification times are captured; a rewind restores them byte for byte |
| T6 | Excluded paths unchanged | a command writes `~/.config/x`, `~/.npm/y` and exports a variable; after rewind all three are as the command left them |
| T7 | External database and global install unchanged | a row inserted into a database outside the project and a global package installed after a checkpoint are still present after rewind |
| T8 | Symlinks | a link inside the project and a link pointing outside are restored as links with their targets; the outside target is not touched; on Windows without Developer Mode the expected privilege error is reported [R27] |
| T9 | No whole-machine rollback | a file created outside the project after a checkpoint survives a rewind; no path outside the project root and its staging sibling is opened for writing during rewind |
| T10 | Destructive command approved | `rm -rf build` shows the approval row with the exact command and cwd; Enter approves; a `before-approved-command` checkpoint exists; the command runs once |
| T11 | Destructive command rejected | Escape rejects; `start` is never called; the directory is unchanged; the agent receives the rejection |
| T12 | Static-inspection caveat | `bash -c "$(printf 'rm -rf build')"` is documented as not flagged; the test asserts the current behaviour so a change is noticed, not that it is safe |
| T13 | One writer | a second session binding the same workspace gets `workspace_busy`; two commands in one session run concurrently; a start during a checkpoint gets `checkpoint_in_progress` |
| T14 | Crash recovery | killing the server mid-checkpoint leaves no history row and the `.tmp` is removed at startup; killed during a command, the tree is gone and the command is `lost` |
| T15 | Rewind atomicity | crashes injected at each intent phase leave the root as exactly the old or the new tree, never absent, never mixed; on Windows an open file handle makes the rewind fail with `switch_failed` and the project unchanged |
| T16 | Snapshot verification | changing a snapshot file makes `verify` report it and makes a rewind to that checkpoint fail with `checkpoint_corrupt`; a file edited between the two passes causes a retry, then `workspace_unstable` |
| T17 | Hardlink safety | after a checkpoint, an in-place append to a workspace file leaves every snapshot unchanged on every tier |
| T18 | Snapshot timing | 1,000 and 10,000 files of 1 KiB per tier available on the host; results recorded with filesystem, OS and tier, and compared with §6 |

---

## 14. Evidence

### 14.1 References

| Id | Source |
| --- | --- |
| R1 | `rename(2)` (Linux), `RENAME_EXCHANGE`, atomic replace: https://man7.org/linux/man-pages/man2/rename.2.html |
| R2 | `fsync(2)` (Linux), directory entry needs a directory fsync: https://man7.org/linux/man-pages/man2/fsync.2.html |
| R3 | `ioctl_ficlone(2)`, reflink, same filesystem, copy on write, `EOPNOTSUPP`, `EXDEV`: https://man7.org/linux/man-pages/man2/ioctl_ficlone.2.html |
| R4 | `inode(7)`, ctime changed by writing or setting inode information: https://man7.org/linux/man-pages/man7/inode.7.html |
| R5 | `setrlimit(2)` (Linux), `RLIMIT_CPU`, `RLIMIT_AS`, inheritance: https://man7.org/linux/man-pages/man2/setrlimit.2.html |
| R6 | Linux kernel, "Control Group v2", `memory.max`, `cgroup.kill`, delegation: https://docs.kernel.org/admin-guide/cgroup-v2.html |
| R7 | `systemd.resource-control(5)`, `MemoryMax=`, `Delegate=`: https://www.freedesktop.org/software/systemd/man/latest/systemd.resource-control.html |
| R8 | `setpriv(1)`, `--pdeathsig`: https://man7.org/linux/man-pages/man1/setpriv.1.html |
| R9 | `kill(2)` (Linux), negative pid signals a process group: https://man7.org/linux/man-pages/man2/kill.2.html |
| R10 | `flock(2)`: https://man7.org/linux/man-pages/man2/flock.2.html |
| R11 | Apple `clonefile(2)`, copy-on-write clones, same volume, directories discouraged: https://github.com/apple-oss-distributions/xnu/blob/main/bsd/man/man2/clonefile.2 |
| R12 | Apple `rename(2)` / `renamex_np`, `RENAME_SWAP`: https://github.com/apple-oss-distributions/xnu/blob/main/bsd/man/man2/rename.2 |
| R13 | Apple `fsync(2)`, `F_FULLFSYNC`: https://github.com/apple-oss-distributions/xnu/blob/main/bsd/man/man2/fsync.2 |
| R14 | Apple `getrlimit(2)`, resources documented on macOS: https://github.com/apple-oss-distributions/xnu/blob/main/bsd/man/man2/getrlimit.2 |
| R15 | Apple `kill(2)`, process groups: https://github.com/apple-oss-distributions/xnu/blob/main/bsd/man/man2/kill.2 |
| R16 | Microsoft, "Job Objects": https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects |
| R17 | Microsoft, `JOBOBJECT_BASIC_LIMIT_INFORMATION` (`KILL_ON_JOB_CLOSE`, `PROCESS_TIME`): https://learn.microsoft.com/en-us/windows/win32/api/winnt/ns-winnt-jobobject_basic_limit_information |
| R18 | Microsoft, `JOBOBJECT_EXTENDED_LIMIT_INFORMATION` (`JobMemoryLimit`): https://learn.microsoft.com/en-us/windows/win32/api/winnt/ns-winnt-jobobject_extended_limit_information |
| R19 | Microsoft, `MoveFileExW`, cannot replace an existing directory: https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-movefileexw |
| R20 | Microsoft, `FlushFileBuffers`: https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-flushfilebuffers |
| R21 | Microsoft, `CreateHardLinkW`, NTFS yes, ReFS no, same volume: https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-createhardlinkw |
| R22 | Microsoft, `FILE_BASIC_INFO`, `ChangeTime`: https://learn.microsoft.com/en-us/windows/win32/api/winbase/ns-winbase-file_basic_info |
| R23 | Microsoft, "Block cloning on ReFS": https://learn.microsoft.com/en-us/windows-server/storage/refs/block-cloning |
| R24 | Microsoft, "Set up a Dev Drive on Windows 11": https://learn.microsoft.com/en-us/windows/dev-drive/ |
| R25 | Apple `sandbox-exec(1)`, marked DEPRECATED (Xcode man pages mirror): https://keith.github.io/xcode-man-pages/sandbox-exec.1.html |
| R26 | Microsoft, `LockFileEx`: https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-lockfileex |
| R27 | Microsoft, `CreateSymbolicLinkW`, unprivileged creation needs Developer Mode: https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-createsymboliclinkw |

### 14.2 Local checks

Linux 6.12, x86_64, unprivileged user, in a fresh temporary directory.

| Id | Check | Result |
| --- | --- | --- |
| L1 | `cp --reflink=always ws/a r` on tmpfs | `failed to clone … Operation not supported` |
| L2 | `mkdir ws; echo one > ws/a; cp -al ws snap; echo two >> ws/a; cat snap/a` | prints `one` then `two`: an in-place write to a hardlinked workspace file changes the snapshot |
| L3 | `systemd-run --user --scope -p MemoryMax=64M true` | failed: no user bus in the check shell; delegated cgroups unverified |

### 14.3 Measurement

M1: 1,000 and 10,000 files of 1 KiB on ext4, Linux 6.12; wall time of `cp -al` (hardlink tree) and `cp -a` (copy tree) into a new directory on the same filesystem. `cp --reflink=always` failed on that host with `Operation not supported`. Results in §6.
