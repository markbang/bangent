# Local runtime

> **Superseded:** This design document describes the removed single-process local runtime (`Workspace`, `Executor`, tool bridge, `pi_sessions`, and `packages/server/src/pi/`). For the current three-service architecture (`packages/server` + `packages/agent` + `packages/sandbox`), see [ADR 0019 (Tools act in a sandbox)](../decisions/0019-tools-act-in-a-sandbox.md), [ADR 0020 (Runs survive a deploy)](../decisions/0020-runs-survive-a-deploy.md), and [ADR 0022 (Agent service)](../decisions/0022-agent-service.md).

Date: 2026-11-27
Status: superseded by [ADR 0013](../decisions/0013-pi-in-the-server.md) and the current three-service architecture ([ADR 0019](../decisions/0019-tools-act-in-a-sandbox.md), [ADR 0020](../decisions/0020-runs-survive-a-deploy.md), [ADR 0022](../decisions/0022-agent-service.md)). The Workspace, Executor, runtime facade, tool bridge and chat layers it describes were removed; this stays as the historical record of what was built and measured.

The runtime runs a personal agent's commands on the user's own computer, in the user's own project directory, as the user. It has two parts with one job each:

- **Workspace**: state. It binds to the real project directory and owns checkpoint, restore, rewind, history, gc and snapshot verification.
- **Executor**: execution. It starts a command from an argv, streams stdout and stderr, cancels, enforces the timeout and resource limits, and validates the working directory.

Approval is neither. It belongs to the product and gates `Executor.start` (§8).

Citations: `[R…]` is an official manual page, kernel or systemd document, or Apple or Microsoft document (§14.1). `[L…]` is a local check (§14.2). `[M1]` is the snapshot measurement (§6). Statements without a citation are design decisions.

---

## 1. Scope

v0:

- One Workspace implementation: directory snapshots of the real project directory, the same on Linux, macOS and Windows.
- One Executor implementation: `local`.
- One user, one computer, one runtime process per data directory.
- Chat layers (ADR 0010), Linux only: a chat's Workspace is its layer over the main folder, and each of its commands sees the main folder through the layer, mounted in a user and mount namespace of the command's own. A view, not isolation.

Not in v0: an isolated executor of any kind, bwrap or `sandbox-exec` setup, containers, VMs, E2B, images, templates, tool catalogs, package installation, credential profiles, secret injection, whole-machine rollback.

---

## 2. Shape

```text
browser ── Bun server (Hono /api)
             └─ Session (one per conversation)
                  ├─ approval gate (product) ── decides whether start may be called
                  └─ Runtime facade ── start(request) → RuntimeRun, rewind (§9.5)
                       ├─ Workspace ── project directory + checkpoint store
                       └─ Executor: local ── start(spec) → Run
```

- The runtime is a library in the server process. It opens no listener.
- One runtime process owns one data directory, enforced by an exclusive lock on `<data>/runtime.lock`: `flock(2)` with `LOCK_EX|LOCK_NB` on Linux and macOS [R10], `LockFileEx` with `LOCKFILE_EXCLUSIVE_LOCK|LOCKFILE_FAIL_IMMEDIATELY` on Windows [R26]. A second process fails with `runtime already running (pid N)`.
- The Runtime facade (§9.5) is the only code that calls both Workspace and Executor; the Session calls the facade. The facade tells the Workspace when commands are running (§5.5). Neither interface refers to the other's types.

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
  policy: ExclusionPolicy                    // the policy this entry was taken or applied with (§3.4)
  pruned: number                             // top-most excluded entries, each counted once, not walked
  notMaterialised?: number                   // rewind only: target entries the current policy excludes
  createdAt: string
}

interface ExclusionPolicy {
  source: 'default' | 'config'
  exclude: string[]                          // the effective list; never contains the .git rule
  respectGitignore: boolean
  configSha256?: string                      // of .bangent/checkpoint.json, when source is 'config'
}

interface VerifyReport { seq: number; ok: boolean; mismatched: string[]; missing: string[] }
interface GcPolicy { keepPerWorkspace: number }            // default 20
```

### 3.2 Behaviour and failures

| Operation | Precondition | Result | Failures |
| --- | --- | --- | --- |
| `bind` | project root exists, is a directory, is not inside the data directory, and no other session holds this workspace | a Binding; the workspace row records the canonical root | `not_a_directory`, `workspace_busy` (names the holder), `root_changed` (an existing workspace id bound to a different path) |
| `checkpoint` | no command running in the session | new history entry with a snapshot and manifest of the included paths (§3.4) | `commands_running`, `checkpoint_config_invalid` (§3.4), `workspace_unstable` (§5.3), `checkpoint_failed` (disk, permissions) |
| `restore` | no command running; `seq` is a checkpoint | the listed paths replaced from that checkpoint, each by its own atomic rename; a `restore` entry appended | `commands_running`, `checkpoint_corrupt`, `path_outside_project`, `path_excluded` (the path is excluded by the current policy or lies in a `.git`) |
| `rewind` | no command running; parent of the root writable | a `before-rewind` checkpoint, then the included tree switched to checkpoint `seq` while excluded paths and every `.git` are carried over untouched (§5.4); a `rewind` entry appended | `commands_running`, `checkpoint_corrupt`, `checkpoint_config_invalid`, `parent_not_writable`, `carry_conflict`, `carry_failed`, `switch_failed` (open handles on Windows) |
| `verify` | — | every file in the snapshot re-hashed against its manifest | never modifies anything |
| `gc` | — | deletes snapshots outside the policy, then every pack (§5.2) that no remaining snapshot references | never deletes a snapshot, or a pack it reads, that a running checkpoint, restore, rewind or verify uses |
| `forget` | not bound | history and snapshots deleted | `workspace_bound` |

History is append-only. Rewind and restore never delete newer checkpoints.

### 3.3 Checkpoint boundary

A checkpoint contains only what is inside the project root:

| Included | Not included |
| --- | --- |
| regular files (bytes), directories, symlinks (as links; targets are not followed), except the paths below | `.git` at any depth (§3.5) |
| | paths excluded by the checkpoint policy: by default `node_modules`, `dist`, `build`, `out`, `.cache` and everything the project's `.gitignore` files ignore (§3.4) |
| | `~/.npm`, `~/.cache`, `~/.cargo`, and every other cache outside the project |
| permission bits (`st_mode & 0o777`; on Windows the read-only attribute) | global installs (`npm -g`, `pip --user`, Homebrew, system packages) |
| modification time | `~/.config`, dotfiles and credentials anywhere outside the project |
| | shell history, environment variables, running processes, open ports, network state |
| | external databases and services (Postgres, Redis, Docker volumes, cloud resources) |
| | ownership, xattrs, ACLs, Windows alternate data streams, hard-link groups (each name is stored as its own file) |

Sockets, FIFOs, devices and Windows reparse points other than symlinks are skipped and listed in `skipped`.

A database file inside the project (SQLite, LevelDB, a data directory) is captured as bytes. Those bytes are consistent only if nothing had the database open for writing during the checkpoint. A checkpoint is never transactionally consistent with a database, and rewinding a database file does not undo anything the database already sent elsewhere.

Restore and rewind change the project tree and nothing else. They never roll back the machine.

### 3.4 Checkpoint exclusions

Every checkpoint applies an exclusion policy before it walks or stats anything. An excluded path is not in the manifest, is not snapshotted, and is not restored. An excluded directory is not walked: its contents are never listed, stat-ed or read.

**Default list.** Matched by name at any depth, whether the entry is a file or a directory:

- `node_modules`
- `dist`, `build`, `out`
- `.cache`

plus every path the project's `.gitignore` files ignore (`respectGitignore: true`).

`.git` is not part of this list or of any policy; it is excluded by its own rule (§3.5).

**Project config.** `<project>/.bangent/checkpoint.json`:

```json
{
  "exclude": ["node_modules", "dist", "build", "out", ".cache"],
  "respectGitignore": true
}
```

- Both keys are optional. Absent file: the default list and `respectGitignore: true`. Absent `exclude`: the default list. Absent `respectGitignore`: `true`.
- `exclude` replaces the default list; it does not extend it. To keep `node_modules` excluded while adding `coverage`, list both. To checkpoint `dist`, leave it out.
- Entry grammar: a string without `/` matches every entry with that name at any depth; a string with `/` is a path relative to the project root and matches exactly that path. No globs, no leading `/`, no `.` or `..` segments, no empty strings.
- `respectGitignore: false` stops applying `.gitignore`; paths it would ignore are included unless `exclude` lists them.
- Unknown keys, wrong types or an invalid entry fail the checkpoint with `checkpoint_config_invalid` and the reason. There is no fallback to the default list on a broken file.
- The config is read from the live tree at the start of every checkpoint and every rewind. It is a project file like any other and is itself checkpointed unless excluded.
- A change applies to the next checkpoint only. A checkpoint taken before an override does not contain the newly included paths, and restoring or rewinding to it does not materialise them.

**`.gitignore` semantics.** Patterns come from `.gitignore` files inside the project, at every depth, with gitignore precedence: a file's patterns apply relative to its directory, lower files override higher ones, and `!` negates an earlier pattern [R28]. As in git, a negation cannot re-include a path whose parent directory is excluded, because that directory is never walked [R28]. Other git ignore sources are not read: `.git/info/exclude` lies inside `.git` (§3.5), and `core.excludesFile` is user configuration outside the project [R28]. Files ignored only through those sources are checkpointed. Nested repositories are treated like any other directory: their `.gitignore` files apply, their `.git` is excluded.

**Precedence.** A path is excluded if any rule matches, checked in this order:

1. the `.git` rule (§3.5): always, cannot be changed by any config;
2. the effective `exclude` list (config, or the default list);
3. `.gitignore`, when `respectGitignore` is `true`.

Rules form a union. A `.gitignore` negation only negates `.gitignore` patterns; it cannot re-include a path excluded by rule 1 or 2. A config that names `.git` in `exclude` is valid and changes nothing.

Each history entry records the policy it used (`policy`) and how many top-most entries it pruned (`pruned`). Excluded contents are not counted, because they are not walked.

Exclusion is a cost policy, not a security boundary. It decides what a checkpoint copies; it hides nothing from a command.

### 3.5 `.git` is immutable

- Every entry named `.git`, at any depth, whether a directory (a repository) or a file (a submodule or worktree link), is excluded from every checkpoint. Nested `.git` entries are covered by the same rule; they are excluded and carried over, never dropped.
- Workspace never reads, writes, deletes or restores anything inside a `.git`. The only operation it performs on a `.git` entry is renaming the entry as a whole during a rewind (§5.4), which leaves its contents byte-identical.
- Rewind never runs `git reset`, `git clean`, `git checkout` or any other git command, and never updates the index, `HEAD` or refs.
- If a `.git` entry cannot be preserved through a rewind, the rewind fails before the switch and leaves the project unchanged (§5.4).

Rewind restores files, not version-control state. After a rewind the working tree may differ from `HEAD`, and `git status` may show modified, deleted or untracked files. The user decides what to commit, restore or discard. A rewind does not roll back git history, and it does not clean a dirty working tree.

---

## 4. Executor

Implemented in `packages/server/src/executor/` (Linux). A command is an argv, never a shell string: the Executor passes `argv` to `execve` unchanged and never joins arguments, so quotes, spaces and shell metacharacters reach the program as written. A caller that wants a shell passes one explicitly, e.g. `['sh', '-c', script]`.

### 4.1 Interface

```ts
openExecutor({ dataDir, graceMs?, outputLimitBytes? }): Promise<Executor>   // graceMs 2000, outputLimitBytes 1 MiB per stream

interface Executor {
  readonly kind: 'local'                     // future isolated kinds: §10
  readonly startup: { interrupted: { id: string; groupKilled: boolean }[] }
  probe(): Promise<ExecutorProbe>
  start(spec: RunSpec): Promise<Run>
  get(id: string): RunInfo | undefined
  close(): Promise<void>                     // terminates running groups, records them `closed`
}

interface ExecutorProbe {
  kind: 'local'
  platform: string
  graceMs: number
  outputLimitBytes: number
  limits: {
    cpuSeconds: { mechanism: 'RLIMIT_CPU'; max: number | null } | { unavailable: string }
    memoryBytes: { mechanism: 'RLIMIT_AS'; max: number | null } | { unavailable: string }
  }                                          // max: the hard limit the server passes on; null = unlimited
}

interface RunSpec {
  argv: string[]                             // [executable, ...args]; non-empty, no NUL
  projectRoot: string                        // absolute, from the Binding
  cwd: string                                // relative to projectRoot; '' is the root
  env?: Record<string, string | null>        // on top of the inherited environment: set, or null to remove
  limits: Limits
  outputLimitBytes?: number                  // per stream; defaults to the executor's
  onChunk?: (stream: 'stdout' | 'stderr', data: Uint8Array) => void
  onLine?: (stream: 'stdout' | 'stderr', line: string) => void
  stdin?: 'pipe' | 'ignore'                  // default 'ignore'; 'pipe' makes Run.stdin writable
  protocol?: {                               // one stream as newline-framed messages instead of display output
    stream: 'stdout' | 'stderr'
    onMessage: (message: Uint8Array) => void // one call per message, in order, without the trailing \n
    limitBytes?: number                      // total over the run; default 64 MiB
    onError?: (error: string) => void        // once: limit exceeded, or the stream ended inside a message
  }
  overlay?: { upper: string; work: string }  // a chat's layer (ADR 0010): projectRoot seen with upper on top, mounted for this run only
}

interface Limits {
  timeoutMs: number                          // required; 0 = none
  idleTimeoutMs?: number                     // no display bytes and no protocol message for this long; 0 = none
  cpuSeconds?: number
  memoryBytes?: number                       // sampled RSS of the whole group (§7.3)
  memorySampleMs?: number                    // needs memoryBytes; default 250
}

interface Run {
  readonly id: string
  readonly pid: number                       // also the process group id
  readonly stdin: Writable | null            // with stdin: 'pipe'; end() is end of input, not termination
  readonly exit: Promise<Exit>
  info(): RunInfo
  cancel(): Promise<Exit>                    // idempotent
}

interface RunInfo {
  id: string
  status: 'running' | 'ended'
  pid: number
  startedAt: number
  endedAt: number | null
  exit: Exit | null
  termination: {
    reason: 'timeout' | 'idle-timeout' | 'cancel' | 'close' | 'memory-limit' | 'limit-unavailable'
    sigtermAt: number; sigkillAt: number | null
    memory?: { limitBytes: number; rssBytes: number; members: number }   // memory-limit: the sample that crossed it
    error?: string                                                       // limit-unavailable: why
  } | null
  stdout: { bytes: number; truncated: boolean; text: string | null }   // display output only
  stderr: { bytes: number; truncated: boolean; text: string | null }
  protocol: { stream; bytes: number; messages: number; truncated: boolean; error: string | null } | null
  memory: { limitBytes; backstopBytes; sampleMs; samples; peakRssBytes } | null   // with memoryBytes; null when read back from the store
}

type Exit =
  | { kind: 'exited'; code: number }
  | { kind: 'signaled'; signal: string }
  | { kind: 'limit'; limit: 'cpuSeconds'; signal: string }
  | { kind: 'limit'; limit: 'memoryBytes'; signal: string | null }       // terminated by the memory sampler
  | { kind: 'limit-unavailable'; limit: 'memoryBytes'; reason: string; code: number | null; signal: string | null }
  | { kind: 'timeout' | 'cancelled' | 'closed'; code: number | null; signal: string | null }
  | { kind: 'interrupted'; groupKilled: boolean }   // the runtime stopped while it ran (§9.2)
```

There is no approval method and no credential parameter. The `env` override exists so the product can set or clear a variable for one run; the Executor itself adds nothing. stdin is the null device unless the run asks for `stdin: 'pipe'`.

### 4.2 Behaviour and failures

- **Start** resolves once the process exists. Failures, before anything runs: `invalid_argv`, `invalid_env`, `invalid_limits`, `project_root_invalid`, `cwd_outside_project`, `cwd_missing`, `cwd_not_directory`, `command_not_found` (argv[0] not on the run's `PATH`, or not an executable file), `limit_unavailable` (names the limit), `spawn_failed`, `executor_unavailable` (orphan protection is down, §7.2), `executor_closed`.
- **Working directory.** An absolute `cwd`, or `..` segments that leave the root, fail with `cwd_outside_project`. The resolved directory, after following symlinks, must lie inside the canonical project root, or the start fails with `cwd_outside_project`. This fixes where the command starts, not where it can go (§7.1).
- **Streams.** stdout and stderr are separate. Each chunk is delivered to `onChunk`, and each completed line to `onLine`, as it arrives; nothing waits for the stream to end. Each stream is captured up to `outputLimitBytes`; later bytes are still read, so the command never blocks on a full pipe, but they are counted in `bytes`, dropped, and the stream is marked `truncated`.
- **Input.** With `stdin: 'pipe'`, `Run.stdin` is the write end of the process's stdin; otherwise it is `null` and stdin is the null device. Ending it is end of input: a process that exits on EOF exits normally, one that ignores EOF keeps running. A write after the process closed its stdin fails in the writer's callback; it never crashes the server. The pipe is closed when the run ends.
- **Protocol channel.** `protocol.stream` is read as newline-framed messages, not display output: each message goes to `onMessage` once, in order, as raw bytes without the `\n`, and the stream is not passed to `onChunk`/`onLine` nor captured (its display `bytes` stay 0). The other stream is display output as above. The display cap does not apply; `limitBytes` (default 64 MiB) bounds the whole stream. Past it, or when the stream ends inside a message, the unfinished message is dropped, never delivered as complete; `protocol.truncated` is set, `protocol.error` says what happened, `onError` is called once, and nothing more is delivered. `protocol.bytes` counts every byte the process wrote on the stream.
- **Output retention.** Captured output lives in memory only, for running runs and the last 100 ended ones; after that, and after a restart, `text` is `null`. The run record on disk holds no argv, environment or output.
- **Timeout.** Runs from start. At expiry the group is terminated (§7.2) and `exit` is `timeout`, termination reason `timeout`.
- **Idle timeout.** `idleTimeoutMs` restarts on every display byte and every completed protocol message; input written to stdin does not count. At expiry the group is terminated the same way: `exit` is `timeout`, termination reason `idle-timeout`. Both limits may be set; the first expiry wins.
- **Cancel.** Same termination path; `exit` is `cancelled`; further calls return the same exit and send nothing. Cancelling a run that has already exited changes nothing.
- **Close.** Same termination path for every running run; `exit` is `closed`.
- **Termination is reported.** `termination` records when `SIGTERM` was sent and, if the group outlived the grace period, when `SIGKILL` was; `exit.signal` is the signal that ended the leader (`null` if it exited with a code, e.g. from a trap).
- **Limits.** A requested limit is set or the start fails with `limit_unavailable` (§7.3). A limit is never silently dropped.
- **Memory limit.** Every `memorySampleMs` the Executor sums the RSS of the group; past `memoryBytes` it terminates the group by the same path, with termination reason `memory-limit` and `exit` `limit` / `memoryBytes`. If it cannot sample a live run, it terminates the group with reason `limit-unavailable` and `exit` `limit-unavailable`, `reason` naming the failure. A leader that exits first keeps its own exit, and timeouts, cancel and close are unchanged: whichever termination comes first is the one reported.
- **Leftovers.** No process of the group outlives the run: when the leader exits, anything left in its group is killed.
- **Exit precedence.** The first of termination (timeout, idle timeout, cancel, close, memory limit, limit unavailable) and the leader's natural exit wins.
- **One runtime per data directory.** A second `openExecutor` on the same `dataDir` fails with `runtime_busy`.
- **Stdio settings.** An unknown `stdin` or `protocol.stream` fails the start with `invalid_stdio`; a bad `protocol.limitBytes` or `idleTimeoutMs` with `invalid_limits`.
- **Schema.** `executor.sqlite` is at version 2 (version 1 plus a `protocol` column); a version 1 database is migrated in place on open.


---

## 5. Snapshot design

### 5.1 Tiers

Included regular files up to 1 MiB are not stored one file each: their bytes go into the checkpoint's pack (§5.2), and a file whose content is already in a pack is referenced, not stored again. For every larger regular file, a checkpoint picks the first tier that is safe and available:

1. **Reflink.** A copy-on-write clone: the snapshot shares storage with the workspace file, and a later write to either stays private to the file written [R3] [R11] [R23]. Safe for writable files. Requires that the checkpoint store be on the same filesystem as the project [R3] [R11] [R23] and that the filesystem support it (Linux: `FICLONE`, `EOPNOTSUPP` where unsupported [R3]; macOS: `clonefile(2)` on APFS, files only [R11]; Windows: block cloning on ReFS, including Dev Drive, natively in copy operations from Windows 11 24H2 [R23] [R24]).
2. **Hardlink, between snapshots only.** If the file is unchanged since the previous checkpoint (§5.2), the new snapshot links to the previous snapshot's inode. The workspace file is never linked.
3. **Copy.** Otherwise, a full copy.

**A hardlink never connects a workspace inode to a snapshot.** A hard link is the same inode under two names, so an in-place write to the workspace file changes the snapshot too. Reproduced: after `cp -al ws snap` and `echo two >> ws/a`, `snap/a` contains `two` [L2]. Tools that save by writing a new file and renaming it would not show this, but in-place writers (shell `>>`, many build tools, databases) would, and the runtime cannot know which kind will touch a file. Links between two snapshots are safe because nothing writes snapshot files: they are created read-only, the store directory is private to the runtime (0700), and `verify` detects any change (§5.3). Windows supports hard links on NTFS but not on ReFS [R21], so on ReFS tier 2 is unavailable and tier 1 is used instead.

**Packs are never linked.** A pack is a new file the runtime writes with the bytes it read from the project, created read-only (0444) in the private store; no project inode is ever part of a pack, so the rule above holds for packed files by construction.

**Restore and rewind never hardlink.** They materialise from a snapshot into the project by copy from a pack, or by reflink or copy from `tree/`. A hardlink there would let the next workspace write change history.

Small files are deduplicated by content: a changed file is stored once in the pack of the checkpoint that first saw it, and later snapshots reference it. For larger files, where reflink is unavailable there is no block-level deduplication: each changed file is stored in full, and unchanged files are shared only through tier 2. Without tier 2 either (a store on a different filesystem from the project, or ReFS without reflink), every large file is copied at every checkpoint.

### 5.2 Checkpoint

Layout, under `<data>/store/<workspace>/` (ADR 0003):

- `<seq>/manifest.json`: every included entry in byte order of path, with type, mode, size, times and file id; a file also has its SHA-256 and, if packed, `blob: { pack, offset }` (its length is its size).
- `packs/<seq>`: the bytes of the small files first stored by checkpoint `seq`, back to back. A manifest may reference blobs in its own pack and in packs of earlier checkpoints.
- `<seq>/tree/`: files above the pack limit, one file each, by tier (§5.1). Version 1 manifests, written before packs, have every file here and no `blob`; they are read the same way.

1. The Session has confirmed no command is running and holds the workspace's operation lock; `Executor.start` for this session is refused with `checkpoint_in_progress` until the lock is released (§9.3).
2. Read and validate the exclusion policy (§3.4). Walk the project root without following symlinks. For each directory, read its entries and drop every excluded name before anything is stat-ed: the entry type comes from the directory listing, and an `lstat` is made only where the filesystem reports an unknown type. A dropped directory is not descended into. For each remaining entry, record `path`, `type`, `mode`, `size`, `mtimeNs`, the change time (`st_ctime` on Linux and macOS, which changes on every write and metadata change [R4]; `ChangeTime` on Windows [R22]) and the file id. Record each dropped top-most path in the carry list used by rewind (§5.4).
3. For each included regular file, compute its SHA-256. A file up to 1 MiB whose hash is already referenced by the previous manifest, or already in this checkpoint's pack, reuses that blob; otherwise its bytes are appended to `packs/<seq>`. A larger file goes into `<seq>.tmp/tree/`: if it equals the same path in the previous manifest, tier 2 (link the previous snapshot's file) or tier 1 if that is the probed tier; otherwise tier 1 or 3. v0 hashes every included file at every checkpoint; skipping the hash on matching metadata is a v1 reduction (§6.2). Directories and symlinks (with their target text) are recorded in the manifest only.
4. Stability pass (§5.3).
5. `fdatasync` the pack and `fsync` the `packs` directory; `fsync` the tree files written by copy and the tree directories that gained entries; write `manifest.json` and `fsync` it and `<seq>.tmp`; rename `<seq>.tmp` to `<seq>`; `fsync` the store directory [R1] [R2]. Each of these names exactly what the checkpoint wrote, so no unrelated data on the filesystem is flushed. On macOS use `F_FULLFSYNC`, because `fsync(2)` there does not ask the drive to flush its cache [R13]; on Windows `FlushFileBuffers` [R20].
6. Commit: one SQLite transaction (WAL, `synchronous=FULL`) appends the history entry. A checkpoint exists if and only if this row exists.

### 5.3 Verification

- **Stability.** Other programs can write the project while a checkpoint runs (the user's editor, a watcher, a sync client). After step 3, every entry is stat-ed again. If anything changed, the checkpoint is discarded and retried, up to three times, then fails with `workspace_unstable`. A change that is made and reverted between the two passes is not detected.
- **Snapshot integrity.** `verify` re-hashes every file of a snapshot against its manifest, reading packed files from their pack by offset, and reports mismatches and missing files (a missing pack makes every file in it missing). A pack shared by several snapshots is checked by each of them. It runs on demand and on the target snapshot before every rewind and restore; a mismatch fails the operation with `checkpoint_corrupt` and changes nothing.

### 5.4 Rewind: atomic directory switch

The included tree is replaced as a whole, so an observer sees either the old tree or the new one. Excluded paths and every `.git` are not in any snapshot, so the switch carries them from the old tree into the new one by moving them, without copying or modifying them.

1. Read the current exclusion policy (§3.4) and verify the target snapshot (§5.3).
2. Checkpoint the current tree (`before-rewind`), so the rewind can itself be undone. Its snapshot is written now, but its history row is committed only together with the `rewind` row (step 9), so a failed rewind adds no history. Its walk produces the **carry list**: every top-most excluded path in the live tree, which always includes every `.git` entry at any depth.
3. Materialise the target into a sibling of the root, `<parent>/.<name>.rewind-<seq>`, by reflink or copy. A sibling is needed because a rename only works within one filesystem. Entries of the target that the current policy excludes (a checkpoint taken under an older config) are not materialised and are counted in `notMaterialised`; the live versions of those paths are carried instead.
4. Pre-check, before anything moves: for each carry path, every parent component that exists in the staging tree must be a directory. A file or symlink in its place fails the rewind with `carry_conflict`, naming the path; staging is deleted and the project is unchanged. Missing parent directories are allowed and will be created.
5. Record an intent row in SQLite: `{workspace, root, staging, old, carry, carryList, phase: 'staged'}`, where `carry` is `<parent>/.<name>.carry-<seq>`.
6. Move aside (`phase: 'carrying'`): rename each carry path from the root into `carry` at the same relative path. Each is one rename of the whole entry; its contents are not read. If any rename fails (on Windows, for example, a process holding a file inside `.git` or `node_modules` open), move back every entry already moved, delete staging, and fail with `carry_failed`. The project is unchanged.
7. Switch (`phase: 'carried'`):
   - Linux: `renameat2(RENAME_EXCHANGE)` swaps the root and staging directories atomically [R1].
   - macOS: `renamex_np(RENAME_SWAP)` where the volume supports it [R12].
   - Otherwise, and always on Windows, where `MoveFileEx` cannot replace an existing directory [R19]: rename the root to `<parent>/.<name>.old-<seq>`, set `phase: 'moved-old'`, then rename staging to the root. If the first rename fails (`switch_failed`), move the carry paths back, delete staging, and stop; the project is unchanged.
8. Move back (`phase: 'switched'`): rename each carry path from `carry` into the new root at its relative path, creating missing parent directories (mode 0755).
9. Commit: one transaction appends the `before-rewind` and `rewind` entries and marks the intent `committed`; then delete the old tree (which by now holds only included paths, all captured by the `before-rewind` checkpoint), remove the empty `carry` directory and delete the intent row.

**A live rewind that fails rolls back from any phase.** If any step before the commit fails while the caller is still waiting, including after the switch (steps 7–8), the rewind records `rollingBack` in the intent, moves the carried paths that are already back in the new tree into `carry`, switches the old tree back to the root (a second exchange, or two renames), moves every carried path back, restores the mtimes of the directories the moves touched, deletes staging, the `carry` directory and the `before-rewind` snapshot, and deletes the intent. The call rejects (`carry_failed`, `switch_failed`, or `rewind_failed` after the switch) and the project is exactly as before the call; only a failure of the rollback itself reports `rewind_incomplete` and leaves the intent for startup. Rolling forward (§9.2) is only for a process that died, which has no caller to report a failure to.

Between steps 6 and 8 the project root has no `.git`, `node_modules` or other carried paths. Rewind requires that no session command runs (§9.3), but the user's own tools can observe this window; a `git` command run in it fails.

Effects the user sees: programs with a working directory or open files in the old tree (shells, editors, dev servers) keep pointing at the old inodes and must reopen the project. On Windows, an open handle anywhere inside the root makes a rename fail; the rewind then stops before the switch as described and leaves the project unchanged. After a rewind, `git status` may show changes (§3.5).

`restore(seq, paths)` replaces individual paths instead: each is materialised next to its target and renamed over it. It is atomic per path, not across paths. A path that the current policy excludes, or that lies in a `.git`, fails with `path_excluded`.

### 5.5 One writer

- A workspace has at most one holder session: `workspace_bindings(workspace PRIMARY KEY, session)` in SQLite. A second `bind` fails at once with `workspace_busy`; it does not queue.
- Within one session, commands may run concurrently; they count as one writer.
- The user is always a second, uncoordinated writer of the same directory. §5.3 is the defence; it is a detection, not a lock.

---

## 6. Trade-off: snapshot cost is per included file

A directory snapshot visits every included file on every checkpoint, so its time grows with the number of included files, not with the size of the change. Reflink and hardlink make each file cheap, but not free; copy adds the bytes. Before the exclusion policy (§3.4), a project with a large `node_modules` paid for every one of those files at every checkpoint, even when the agent changed one line. With the default policy, `node_modules`, build output, caches, ignored files and `.git` are skipped at the directory level and cost one directory-listing entry each; the remaining cost is per included file.

### 6.1 Measurements and budget

Tree-copy cost by tier [M1]:

| Files | Hardlink (`cp -al`) | Copy (`cp -a`) |
| --- | --- | --- |
| 1,000 | 0.050 s | 0.107 s |
| 10,000 | 0.439 s | 0.972 s |

Checkpoint cost with and without the exclusion policy, p50 over 9 runs [M2]:

| Case | Files | p50 |
| --- | --- | --- |
| 1k project, all included | 1,000 | 0.099 s |
| 10k project, 9k in `node_modules` | 10,000 | 1.081 s |
| 10k project, default exclusions | 1,000 included, 9,000 skipped | 0.103 s |

**Budget: a project of 10,000 total files with the default exclusions checkpoints in p50 ≤ 150 ms.** The measured 0.103 s meets it.

The implementation, on the real checkpoint path (walk, SHA-256 of every included file, snapshot, stability pass, manifest, `syncfs`, history row), p50 over 9 runs [M3]:

| Case | Included files | tmpfs, first | tmpfs, repeat | ext4, first | ext4, repeat |
| --- | --- | --- | --- | --- | --- |
| 1k project, all included | 1,000 | 0.103 s | 0.117 s | 0.178 s | 0.139 s |
| 10k project, 9k in `node_modules`, no exclusions | 10,001 | 1.098 s | 0.779 s | 1.664 s | 1.197 s |
| 10k project, default exclusions | 1,000 | 0.097 s | 0.066 s | 0.197 s | 0.111 s |

"First" is a checkpoint into an empty store, so every file is copied; "repeat" follows an earlier checkpoint with one file changed, so unchanged files take the hardlink tier. The budget is met on tmpfs and, for repeat checkpoints, on ext4; a first checkpoint on ext4 misses it. On that ext4 host, creating 1,000 files costs 0.11–0.19 s whether the creates are sequential or 64-way concurrent, so the miss is inode creation, which the v1 reductions in §6.2 do not remove for a first checkpoint; the reflink tier does not remove it either.

Why it holds: the 9,000 `node_modules` files are under one excluded directory, which is dropped by name and never walked, so the checkpoint pays for the 1,000 included files, not the 10,000 total. The 10k-with-exclusions case costs about the same as the 1k project (0.103 s against 0.099 s). The 1.081 s row is the same project without the policy; it is the reason the policy exists.

Limits of these numbers:

- They are a first-checkpoint, full-copy proxy: `cp --reflink=always` reported `Operation not supported` on the ext4 host (also reproduced on tmpfs [L1]), so every file was copied. The reflink tier, which is preferred, has not been measured; it must be measured on APFS, on ReFS and on a reflink-capable Linux filesystem.
- A product checkpoint does more than a copy: it hashes every included file, writes the manifest, and stats every entry twice (§5.3). The budget must be measured again in the implementation, on the real code path, and T29 records it.
- The hardlink column is the cost of linking a tree; in this design hardlinks are used only between snapshots (§5.1), never for writable workspace files.

**Where the ext4 time goes** [M4]. 10k project with the default exclusions, 1,000 included files of 1 KiB, p50 per phase:

| Phase | First | Repeat |
| --- | --- | --- |
| walk and `lstat` | 12 ms | 12 ms |
| read and SHA-256 | 18 ms | 15 ms |
| snapshot files: create (first) or hardlink (repeat) | 59 ms | 23 ms |
| stability re-stat | 10 ms | 9 ms |
| manifest | 2 ms | 2 ms |
| `syncfs` | 28 ms | 10 ms |
| rename, store-directory `fsync`, SQLite row | 4 ms | 4 ms |
| total | 136 ms | 81 ms |

In the per-file layout measured in [M4], each checkpoint made three durability calls: one `syncfs`, one `fsync` of the store directory and one `fsync` of the SQLite WAL. A snapshot file is created with `open(O_CREAT|O_EXCL, 0444)`, one `write` and `close`, and each included file is read with a single `read` of its walked size; this removed 3,000 of 11,114 syscalls per first checkpoint and 12–21 ms of its time in an interleaved comparison.

The floor of this layout on that host is the cost of its primitives for 1,000 files: creating them and one `syncfs`, 124 ms; two `lstat` passes, 22 ms; read and hash, 15–35 ms. The first checkpoint therefore meets 150 ms only when the host is quiet (0.133 s), and misses it under I/O contention (0.152–0.200 s in the same hour). Flushing differently does not help: `fsync` of each file costs 2.9 s sequentially and 0.93 s 64-way concurrent. `syncfs` also flushes unrelated dirty data on the filesystem: in the first run after a project was written it took 0.22 s.

On that host one 1,000 KiB pack file with `fdatasync` costs 16 ms against 124 ms, so small files are now packed (§5.2, ADR 0003). The `.tmp`, rename and SQLite commit sequence is unchanged, and `syncfs` is replaced by `fsync` of exactly what was written. Measured with the pack layout [M5]:

| Case | Included files | ext4, first | ext4, repeat | tmpfs, first | tmpfs, repeat |
| --- | --- | --- | --- | --- | --- |
| 1k project, all included | 1,000 | 0.083–0.088 s | 0.061–0.087 s | 0.050 s | 0.049 s |
| 10k project, 9k in `node_modules`, no exclusions | 10,001 | 0.454–0.594 s | 0.491–0.676 s | 0.452 s | 0.524 s |
| 10k project, default exclusions | 1,000 | 0.083–0.093 s | 0.067–0.078 s | 0.038 s | 0.044 s |

**The budget is met on ext4 for the first checkpoint and for a repeat.** In an interleaved comparison on one project (27 rounds each), the per-file layout measured p50 0.175 s first and 0.123 s repeat, the pack layout 0.085 s and 0.073 s. A first checkpoint of the 10k case now spends, at p50, 12–22 ms walking, 13–29 ms reading and hashing, 9–17 ms in the stability re-stat, about 1 ms appending to the pack and about 13 ms on the pack `fdatasync`, the manifest and its `fsync`, the directory `fsync`s and the SQLite row; a repeat writes no pack and reads the previous manifest (about 2 ms). What remains scales with the number of included files, which the v1 reductions in §6.2 address.

Disk usage: a small file is stored once per distinct content in the packs that kept snapshots reference; a large file, where reflink is unavailable, is shared between snapshots by hardlink while unchanged and stored again in full when it changes. gc reclaims a pack only when no kept snapshot references any blob in it, so a pack that still holds one referenced file is kept whole; compacting packs is not in v0.

Exclusion is not a security boundary; it only decides what a checkpoint copies. It also decides what a rewind can bring back. Excluded and `.gitignore`d files (a `dist` build, a `.cache`, generated sources, local `.env` files) are in no checkpoint: a rewind carries them over as they are, so they may no longer match the rewound sources, and if a command deletes or overwrites them, no rewind can recover them. Included files created since the last checkpoint are captured by the `before-rewind` checkpoint and stay recoverable from it until gc removes it. A user can therefore lose uncheckpointed generated files; the remedy is a config that includes them (§3.4), at their per-file cost.

### 6.2 If the budget is missed: v1 reductions

Not in v0. If a real project misses the budget, these are the next steps, in this order:

1. **Incremental manifest.** Reuse the previous manifest and walk only directories whose own stat changed; copy the previous manifest's entries for the rest. Risk: a directory's modification time changes when entries are created or deleted in it [R4], not when a file inside it is rewritten, so this must still stat every file in unchanged directories, or it degrades into reduction 3.
2. **Metadata-matched files.** Skip the hash, and link the previous snapshot's file, when size, modification time, change time and file id all equal the previous manifest's entry. Risk: a tool that rewrites a file and restores its size and modification time (`touch -r`, `rsync -t`, some build caches) is detected only by the change time and file id, which a copy to another filesystem or a coarse timestamp resolution can defeat; a stale snapshot would then record old bytes under the new state. Mitigation: `verify` before every rewind and restore (§5.3), and a periodic full-hash checkpoint.
3. **Directory-level skip.** Skip a whole directory whose modification time, change time and file id are unchanged, without stat-ing its contents. Risk: a file rewritten in place inside an unchanged directory does not change the directory's timestamps [R4], so its new contents are missed until something else in that directory changes. Mitigation: the same `verify` and periodic full checkpoint; this reduction is opt-in per project.

---

## 7. `local` executor

### 7.1 Environment

- The command runs as the user, with the server's environment: the user's `PATH`, `HOME`, user identity and logged-in state (agent sockets, keychains, CLI logins in the home directory). The runtime adds and removes nothing; only the run's own `env` override (§4.1) changes a variable. If the server runs under a service manager instead of the user's session, whatever that session would have provided is missing; that is the user's setup.
- No shell interprets the command: argv[0] is resolved on the run's `PATH` (or against `cwd` if it contains `/`) and executed with the remaining arguments unchanged. When limits are requested, a fixed `/bin/sh` gate script runs between `prlimit` and the command; it receives argv as `"$@"` and execs it only after the Executor has read `/proc/<pid>/limits` and confirmed every requested limit is in place (§7.3).
- The working directory starts at the project root, or at `cwd` inside it. There is no isolation: the command can `cd` anywhere and touch anything the user can.
- Tool installation is the user's job. The runtime installs nothing and has no tool catalog.

### 7.2 Process tree termination

- Linux: each run starts in a new session and process group (`setsid`), through `setpriv --pdeathsig KILL` [R8] (then `prlimit` and the limit gate when limits are requested, §7.1), which execs the command: the leader dies if the server dies. Termination sends `SIGTERM` to the group (`kill(2)` with `-pgid` [R9]), waits `graceMs` (2 s), then sends `SIGKILL` if any process of the group is still alive.
- The parent-death signal reaches only the leader. For the rest of the tree, each Executor starts one watchdog: a fixed `/bin/sh` script whose stdin is a pipe held only by the server. The Executor registers each run's group with it and removes the group when the run ends. When the server process dies for any reason, including `SIGKILL`, the pipe reaches EOF and the watchdog sends `SIGKILL` to every group still registered. On normal process exit the Executor also kills its running groups synchronously. If the watchdog dies, `start` fails with `executor_unavailable` rather than run without the guarantee.
- macOS and Windows: not implemented in v0; `openExecutor` fails with `unsupported_platform`.
- A process that creates its own session or process group escapes group termination. The run still ends: once the leader has exited, the Executor stops waiting for pipes held open by such a process after the grace period plus one second.

### 7.3 Limits

| Limit | Linux |
| --- | --- |
| `timeoutMs` | timer + group termination |
| `cpuSeconds` | `RLIMIT_CPU`, soft = N, hard = N + 1, set by `prlimit` before exec and inherited by children [R5]. Per process, so a tree can exceed it in total. At N s the kernel sends `SIGXCPU` (`exit` is `limit`); a process that catches or ignores it gets `SIGKILL` at N + 1 s, reported as `signaled`. |
| `memoryBytes` | Sampled resident memory: every `memorySampleMs` (default 250 ms) the Executor scans `/proc`, sums `VmRSS` over every live process whose process group is the run's (descendants included, wherever they were reparented) and, when the sum exceeds `memoryBytes`, terminates the group (§7.2): `exit` is `limit` / `memoryBytes`, termination reason `memory-limit` with the crossing sample. A backstop `RLIMIT_AS` is set too (below). |

**Sampling misses short spikes.** A group that goes over the limit and back down between two samples is not caught, and a group can run up to one interval past the limit before it is stopped; only the backstop bounds how far. A delegated cgroup v2 `memory.max` would be exact (the kernel charges every page as it is allocated), but delegated cgroups were not available in the shell used for the local checks [L3], and v0 does not implement them.

**A sample that cannot be taken is not "under the limit".** If `/proc` cannot be listed, a process cannot be read for a reason other than having exited, or the group has no live member while its leader has not been reaped (re-checked after 200 ms, so a leader that just exited is not mistaken for this), the Executor terminates the group: `exit` is `limit-unavailable` with `reason`, termination reason `limit-unavailable`. A leader that exited before the sample keeps its real exit. `ExecutorOptions.procRoot` (default `/proc`) is where the sampler reads; the tests point it at an unreadable or empty directory to force each failure.

**The `RLIMIT_AS` backstop is not the sampled limit.** It is set (soft = hard) to `max(4 × memoryBytes, memoryBytes + 1 GiB)`, so a group can be seen at twice the limit before the kernel refuses an allocation, and so a program's normal address-space reservation (shared libraries, allocator arenas) is not refused at the limit. It is a real kernel limit, checked on the process by the limit gate like every other; it caps virtual address space, not resident use. An allocation past the backstop fails inside the program, which exits however it handles that, for example Python's `MemoryError` and exit 1, or `dd: memory exhausted`. **That exit is not attributed to the limit:** it is `exited` with the program's code, so code 1 does not mean "no over-limit". Runtimes that reserve large address space up front (JavaScript engines, Go: Bun reserves about 6 GiB of address space at 27 MiB RSS) need a `memoryBytes` whose backstop covers that reservation.

**Cost.** Each sample reads `stat` of every process on the host, so the cost grows with the host's process count, not the group's; it runs once per run with `memoryBytes`, from one unref'd timer that stops when the leader exits or the run is terminated, and never keeps the server alive. Measured (M6): 3.92 samples/s and 2.23 % of one core over a 60 s run, against 0.08 % without sampling; a 1 s run took 3 samples.

An unprivileged process can lower but not raise a hard limit. Before spawning, the Executor reads the hard limits it would pass on (`/proc/self/limits`); a request above them (for `cpuSeconds`, N + 1 above; for `memoryBytes`, its backstop) fails with `limit_unavailable` naming the limit, as does any limit when `prlimit` is missing. `probe` reports the mechanism and these maxima; for `memoryBytes` the mechanism is the `RLIMIT_AS` backstop and `max` its ceiling.

---

## 8. Approval

Approval belongs to the product and gates `start`. The Executor never sees it.

- Before calling `start`, the product inspects the command. If it matches the destructive list, the product shows the existing inline approval row in the conversation: the exact command, its working directory, and the reason it was flagged. Enter approves; Escape rejects.
- Examples that always require approval:
  - `rm -rf` (and `rm -r` / `-f` combinations) on any path;
  - `git push --force`, `git push -f`, `--force-with-lease`;
  - writes outside `$HOME`: `sudo`, redirections or copy/move targets that resolve outside `$HOME`, package-manager commands that write system locations.
- Approval is per command: one approval covers one `start` with that exact argv and working directory, once. There is no "always allow" in v0.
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
2. Delete `<data>/store/*/*.tmp/`, snapshot directories without a history row, and every pack in `<data>/store/*/packs/` that no committed or pending `before-rewind` snapshot references: an unfinished checkpoint, never adopted. Its manifest row does not exist (§5.2). If a committed manifest cannot be read, no pack of that workspace is deleted.
3. For each run record without an exit (`openExecutor`, under its own lock `executor.lock`): the group is the old run's if its leader still has the recorded pid and start time, or if the leader is gone and members of its session remain (a pid is not reused while it names a live process group); then the group gets `SIGKILL`. Record `interrupted` with `groupKilled`. A run is never reported as running after a restart, and never resumed or replayed; the record holds no argv, environment or output.
4. Resolve each rewind intent (§5.4), before deleting orphan snapshots, so that a `before-rewind` snapshot survives a roll-forward. The rule is that no carried path, and in particular no `.git`, is ever deleted: the `carry` directory is removed only when it is empty.
   - `rollingBack` set: a live call had begun to roll back; finish rolling back, whatever the phase.
   - `committed`: delete the old tree and the empty `carry` directory, then the intent.
   - `staged`: nothing moved; delete staging.
   - `carrying` or `carried` (switch not done): rename every carry path found in `carry` back into the old root; delete staging; the rewind failed and the project is as before.
   - `moved-old` (root renamed away, staging not yet in place): if the root path is absent and staging is complete, rename staging to the root and continue as `switched`; otherwise rename the old tree back and continue as `carried`.
   - After an exchange (Linux, macOS), the phase may still read `carried`: compare the root's file id with the recorded staging id. If the new tree is at the root, continue as `switched`; if not, as `carried`.
   - `switched`: rename every carry path still in `carry` into the new root, creating missing parents; then commit as in step 9.
5. Bindings survive; the session reopens on its project.

The project directory itself is never adopted from a half-finished operation: either the commit row exists, or the intent is rolled forward or back to a complete tree.

### 9.3 Checkpoint versus new commands

**Checkpoint rejects new commands; it does not queue them.** While a checkpoint, restore or rewind runs, `start` in that session fails with `checkpoint_in_progress`. A queue would hold commands behind a full-tree walk whose duration grows with the number of included files (§6), and a caller that timed out would not know whether its command later ran. The caller retries.

### 9.4 Crash windows

| Crash during | State after restart | Recovery |
| --- | --- | --- |
| snapshot written to `<seq>.tmp` and `packs/<seq>` | partial `.tmp`, partial or complete pack | both deleted |
| after the rename to `<seq>`, before the commit | complete directory and pack, no history row | not adopted; both deleted at startup or by gc |
| after the commit | committed | normal |
| rewind, before moving anything aside | staging exists, project untouched | staging deleted |
| rewind, while moving carry paths aside | some carried paths (possibly `.git`) in `carry`, root is the old tree | moved back into the old root; staging deleted; project as before |
| rewind, two-step, between the renames | root absent; carried paths in `carry` | finished from staging if complete, else rolled back; carried paths then follow the root |
| rewind, after the switch, while moving carry paths back | new tree at the root, some carried paths still in `carry` | rolled forward: the rest are moved into the new root, then committed |
| rewind, after the move back, before the commit | new tree with carried paths in place, no `rewind` row | completed: the row is appended, the old tree deleted |

### 9.5 Runtime facade: runs, agent hosts and leases

Implemented in `packages/server/src/runtime/` (server only). It is the only code that calls both Workspace and Executor, and it makes one command run the smallest unit that can be rewound. An agent host is a long-lived run that holds its workspace's lease; the commands it starts are nested runs under it.

```ts
openRuntime({ dataDir, workspace?, executor?, bridge? }): Promise<Runtime>   // one data directory: runtime.lock, workspace.sqlite, store/, executor.*, runtime.sqlite, bridge/

interface Runtime {
  start(request: {
    workspace; projectRoot; holder?
    mode?: 'command' | 'agent-host'          // default 'command'
    parentRunId?: string                     // a nested command: its running agent-host parent
    spec: Omit<RunSpec, 'projectRoot'>
  }): Promise<RuntimeRun>                     // RuntimeRun: id, exit, stdin (Writable | null), bridge (ToolBridge | null, §9.6), info(), cancel()
  get(id: string): RuntimeRunInfo | undefined
  lease(workspace): { workspace; runId; holder; projectRoot; acquiredAt } | undefined
  rewind(id: string, to: 'before' | 'after'): Promise<HistoryEntry>
  close(): Promise<void>
}
```

`RuntimeRunInfo` holds the facade run id, the executor run id, the workspace, `mode`, `parentRunId` (or `null`), `status` (`running`, `posting`, `ended`, `interrupted`, `aborted`), the pre and post checkpoint seqs, `postTrusted`, `postError`, `startError`, `recovery`, the command's `exit`, stdout and stderr display `bytes`/`truncated` and the protocol stream's `bytes`/`messages`/`truncated`/`error` (or `null`) read from the Executor's `RunInfo`, and `rewindable.before`/`after`. `runtime.sqlite` (WAL, `synchronous = FULL`, schema version 2: version 1 plus `mode`, `parent_run_id` and a `leases` table, migrated in place) holds the link and the leases; it holds no argv, environment or output, and `get` answers from it while running, after the end and after a restart.

**A run.** Claim the workspace → `bind` (one binding per workspace for the runtime's lifetime, holder default `runtime`; bindings survive close and restart as in §9.2) → `checkpoint('before-approved-command')` → insert the run row → `setCommandsRunning(true)` → `Executor.start` → record the executor run id → on exit `setCommandsRunning(false)`, status `posting` with the exit → post checkpoint → status `ended`. The post checkpoint uses reason `manual`, since `CheckpointReason` has no after-command reason. `exit` resolves after the post attempt, with the command's exit. If `Executor.start` fails, the run is `aborted` with `startError`; the pre checkpoint stays.

**Failure semantics.**

| Command ended with | Post checkpoint | `postTrusted` | `rewindable.after` |
| --- | --- | --- | --- |
| `exited` (any code), `timeout`, `cancelled`, `closed` | taken | `true` | `true` |
| `signaled`, `limit`, `limit-unavailable` | taken | `false`, `postError` says why | `false`: `rewind('after')` fails with `not_rewindable` |
| `interrupted` (the runtime died; found on reopen) | not taken | `false` | `false`; the project is rewound to the pre checkpoint |
| any exit, post checkpoint failed | `null` | `false`, `postError` is the Workspace error | `false` |

`timeout`, `cancelled` and `closed` are terminations the runtime ordered; the tree is what the command left at that moment, and the user asked for it. `signaled` and `limit` come from outside the runtime or from resource exhaustion, so the tree may be partly written. `rewindable.before` is true whenever the run has settled and has a pre checkpoint.

**One operation per workspace.** A second `start`, or a `rewind`, in a workspace with a run, a rewind or an agent host in flight fails with `workspace_running`, before any bind or checkpoint. It is not queued, for the reason in §9.3. Runs in different workspaces run in parallel. The one exception is a nested command of the agent host that holds the lease, below.

**An agent host.** `mode: 'agent-host'` claims the workspace like a run, then takes a binding of its own (released when it ends, unlike a command's) → `checkpoint('before-approved-command')` → inserts its run row and the workspace's lease row in one transaction → `Executor.start`. It does not call `setCommandsRunning`: the agent host is not a running command, so the checkpoints of its nested commands can be taken. Its spec is an ordinary `RunSpec`, so it can use `stdin: 'pipe'`, a protocol channel and `idleTimeoutMs`; `RuntimeRun.stdin` is the Executor's stdin.

**Nested commands.** While a lease is held, `start` in that workspace is decided by the lease before anything else:

| Request | Result |
| --- | --- |
| a different holder, any mode | `workspace_busy`, naming the lease holder and the agent run, before any checkpoint |
| the lease holder, without `parentRunId`, with another `parentRunId`, or `mode: 'agent-host'` | `workspace_busy`, naming the holder: it is not a nested command |
| the lease holder, `parentRunId` = the agent run, a different project root | `invalid_start` |
| the lease holder, `parentRunId` = the agent run | queued behind the agent's earlier nested commands, then run as a command on the agent's binding |

A nested command runs exactly like a command: pre checkpoint → run row with `parent_run_id` → `setCommandsRunning(true)` for its own execution only → exit → `setCommandsRunning(false)` → post checkpoint. The next queued nested command starts after the previous one's post attempt, so nested commands started together all complete, one after another, with no `workspace_running`; `start` resolves when the command has actually started. A `parentRunId` that names no running agent host in that workspace fails with `invalid_start`.

**End of the lease.** When the agent host exits, for any reason (natural exit, cancel, idle timeout, close): its running nested command is cancelled, queued ones fail with `invalid_start` without running, then the agent host's post checkpoint is taken as for a command, and finally, whether or not the post succeeded, the lease row is deleted and its binding released. `exit` resolves after that, so once it resolves `lease(workspace)` is `undefined` and another holder can bind.

**Recovery**, inside `openRuntime`, after the Workspace (§9.2) and Executor have recovered and before it returns. For each run row still `running` or `posting`:

| Found | Status | Project |
| --- | --- | --- |
| `running`, executor exit `interrupted` | `interrupted`, exit from the Executor, no post, `recovery.reason` | rewound to the pre checkpoint (`recovery.rewindSeq`) |
| `running`, no executor run id (died between spawn and recording it) | `interrupted`, exit `null` | rewound to the pre checkpoint |
| `running` with a recorded executor exit, or `posting` | `ended`, the command's exit, no post, `postError` | left as the finished command wrote it |
| agent host, `running`, executor exit `interrupted` | `interrupted`, no post, `recovery.rewoundTo` `null` | not rewound: its nested commands carry their own checkpoints; `rewind(id, 'before')` stays available |

A nested command is recovered like a command. Then every lease row left behind is released, with its binding, and listed in `releasedLeases`: a lease never outlives the runtime process that took it, so an abandoned lease is always found by the next open and cannot block the workspace.
If a rewind fails, `openRuntime` fails with `recovery_failed`, naming the run, the project and the cause, and closes everything; the row stays unfinished and is retried on the next open. Rewinding twice to the same checkpoint gives the same tree, so a crash between the rewind and the row update is safe.

### 9.6 Tool bridge

Implemented in `packages/server/src/runtime/bridge.ts`, `files.ts` and `approval.ts`. Every agent-host run gets one HTTP endpoint on a Unix socket, `<dataDir>/bridge/<runId>.sock` (`0600`, directory `0700`), through which the agent calls its tools. The socket path and a run-scoped random bearer token go into the agent's environment as `BANGENT_TOOL_SOCKET` and `BANGENT_TOOL_TOKEN`; the token is held in memory only, never stored, logged or passed to nested commands (they inherit the server's environment, not the agent's).

**Lifetime.** The endpoint opens after the agent's run row and before `Executor.start`, serves once the lease is in place, and closes when the run ends for any reason (exit, cancel, idle timeout, close, failed post) before its nested commands are cancelled. A refused start closes it. Closing stops the server, unlinks the socket (a request then fails with `ENOENT`) and records `closed`. A runtime killed with its endpoints open leaves socket files nobody answers (`ECONNREFUSED`); the next `openRuntime`, holding the data directory's lock, removes them and lists them in `staleSockets`. A path names its run id and listening on an existing path fails, so a path is never reused.

**Requests.** `POST /tools` with `{tool, args}`; success is `200 {ok: true, result}`, failure is non-2xx `{ok: false, error: {code, message}}`. A missing, wrong or retired token is `401 unauthorized` and an audit entry (a retired one names its ended run). Audit entries carry the event, the run and a detail: never a token, argv beyond the program name, content or output; the default sink is one JSON `console.warn` line, `RuntimeOptions.bridge.onAudit` replaces it.

| Tool | Args | Result |
| --- | --- | --- |
| `bash` | `argv` (required array), `cwd`, `timeoutMs` (default 30 s), `idleTimeoutMs`, `outputLimitBytes` (default 1 MiB), `cpuSeconds`, `memoryBytes`, `memorySampleMs` (positive integers, none by default; `memorySampleMs` needs `memoryBytes`; §7.3) | `runId`, `exit`, `signal`, `stdout`, `stderr`, `truncated`, `bytes`, `limits` (the limits requested), `memory` (`limitBytes`, `backstopBytes`, `sampleMs`, `samples`, `peakRssBytes` as applied, or `null`) |
| `read` | `path` | `path`, `content`, `bytes` |
| `write` | `path`, `content` | `path`, `bytes` |
| `edit` | `path`, `oldText` (must occur exactly once), `newText` | `path`, `bytes` |

**bash** never parses a shell string: a `command` field, a non-array `argv` or an `argv[0]` that looks like a command line is `invalid_request`. The approval hook (`RuntimeOptions.bridge.approval`) sees `{runId, tool, argv, cwd}` before anything starts and returns `allow`, `deny` (`403 approval_required`, "command requires approval") or `pending` (`202 approval_pending` with the approval id; the request returns at once and nothing runs). The default allows a bare read-only program (`cat`, `head`, `tail`, `ls`, `pwd`, `stat`, `wc`, `grep`, `rg` without `--pre`, `printf`, `echo`, `true`, `false`, `test`, `git status|diff|log|show` without `--output`/`--ext-diff`) and denies everything else, including shells and any path. An allowed command is a nested run of the agent (§9.5), queued like any other; its exit, signal, timeout and truncation are a normal `200` result, and a start failure answers with the Executor's or Runtime's own code. `cpuSeconds`, `memoryBytes` and `memorySampleMs` are the Executor's limits, validated before approval (`invalid_request`). A limit the Executor cannot set is `422 limit_unavailable` with `limit`, `requested` and every unset limit in `unavailable`; nothing ran. A memory sampler that fails mid-run is also `422 limit_unavailable`, with `reason`, the exit and the output; the command was stopped. A run ended by a limit (exit `limit`: `cpuSeconds` with `SIGXCPU`, or `memoryBytes` with the signal that ended the leader) is `422 limit_exceeded` with `limit`, `requested` and the whole result. An allocation refused by the `RLIMIT_AS` backstop is the command's own exit, a normal `200` (§7.3).

**Pending approvals.** `askApproval` allows what the default allows and makes everything else `pending` with a fresh id and the default's reason. The bridge keeps a pending request's whole spec in memory and answers `202 approval_pending` with `approvalId`, `argv`, `cwd` and `reason`; nothing runs. It runs only with two keys: the host records the user's answer in-process with `ToolBridge.decide(approvalId, 'allow' | 'deny')` (never over the socket; once per approval), and the agent then sends `POST /approvals/<id>` `{"confirmed": boolean}` with its token. The approval is removed by that request whatever the answer. Both allowing runs the stored spec as a nested command and returns the normal bash result; `confirmed: false` or a host `deny` is `403 approval_required` "the user declined …; nothing ran"; `confirmed: true` without a host answer is `403 approval_required` too, so a token alone cannot approve. A second answer, or an unknown id, is `404 approval_unknown`. Closing the endpoint drops every pending approval and audits how many; after a crash none exists, because they were never stored.

**Files** are relative to the workspace root, or absolute inside it, and walked one component at a time with `lstat`. `read` also opens absolute paths inside the bridge's `readRoots`, read-only: the skill directories Pi lists (ADR 0009). Any other absolute path is `path_absolute`, a `..` segment `path_escape`, a symbolic link as the file `path_symlink_file`, a link to or through a directory `path_symlink_dir`, empty or NUL `path_invalid`, and a write inside `.git` `path_protected` (§3.5). `write` and `edit` write a temporary file beside the target, fsync it, rename it over the target (keeping its mode) and fsync the directory; a failure removes the temporary file. Missing parents are created only as the walk validates them. A file over `fileLimitBytes` (default 1 MiB) is `file_too_large` naming the limit, for read, write and the result of an edit. On a chat's layer (ADR 0010) the same rules hold in the chat's view of the main folder: a read finds the file in the layer or in main, and a write lands in the layer, copying directories up, after the chat's running command.

### 9.7 Pi host

Implemented in `packages/server/src/pi/`. `startPiHost` runs `node <pinned Pi 1.6.1 cli.js> --mode rpc` as the workspace's agent-host run (§9.5): `stdin: 'pipe'`, stdout as the protocol stream, no wall-clock limit. `PiRpc` frames commands on stdin and settles each by its `response` id; every other record is an event of the current prompt, which ends only at `agent_settled` (an abort too, with `aborted: true`). Ending stdin is Pi's orderly shutdown.

- **Bridge tools only.** `--no-builtin-tools --no-extensions --no-mcp --no-themes`, so no tool runs outside the bridge, and `--approve` with skills, prompt templates and context files on, so Pi reads `AGENTS.md`, its agent directory and the project's `.pi/` and `.agents/skills` as the CLI does (ADR 0009). On a layer Pi's working directory is the main folder; for a chat with a folder of its own the server adds the main folder's `.agents/skills` with `--skill`. The only extensions are `bridge-extension.ts` and the provider's own, each with `-e`. The bridge extension registers `bash` (`argv`, `cwd`, `timeoutMs`; no shell string), `read`, `write` and `edit`, each one request to the run's tool bridge (§9.6); the provider is offered exactly those four. A bridge error is the tool's error, `<code>: <message>`, so the model sees the bridge's own words. A bash result ends with `[run <runId>: exit N]` and carries `runId` in `details`; a non-zero exit is a tool error.
- **Approval.** For a `202 approval_pending` the extension calls `ctx.ui.confirm("Run this command?", <command line>\napproval:<id>)`, which RPC mode emits as `extension_ui_request`. The host links the request to the bridge's pending approval and attaches `approval` (`approvalId`, `argv`, `cwd`, `reason`, `command`, all from the bridge, not from Pi) to the event; any other dialog is dismissed with `cancelled`. `PiHost.respond(requestId, confirmed)` records the answer with `decide`, then sends `extension_ui_response`; the extension posts the answer to `/approvals/<id>`. `mapPiEvent` turns the linked request into a `data-approval` part (`runId`, `requestId`, `approvalId`, `question`, `command`); the chat page queues it in the existing `ApprovalStack` and answers at `POST /api/chat/<runId>/approvals/<requestId>`, which reaches `SandboxProvider.respond` (`createPiSandboxProvider` for a Pi host).
- **Environment from an allowlist.** Every inherited variable is removed; `PATH`, a private `HOME`, `TMPDIR`, `LANG`, `PI_CODING_AGENT_DIR` (the agent directory, §9.8), `PI_OFFLINE` (unless the provider is remote), `PI_SKIP_VERSION_CHECK`, `PI_TELEMETRY` and the provider's own variables are set. So the agent directory is Pi's only configuration: no key or base URL of the server's environment reaches it (ADR 0008). Pi's per-chat state (`home/`, `sessions/` for `--session-dir`, `tmp/`) lives in the caller's `stateDir`, under the server's data directory.
- **Provider.** The server passes none: Pi starts on the default model of its agent directory, without `--provider` or `--model` (§9.8). Tests may pass a provider's extensions, name, model and variables, as the local fake provider in `scripts/fixtures/pi-rpc/` does, offline.
- **Session.** `startPiSession` keys Pi's `sessionId` (from `get_state`) by the chat session in the server database (`pi_sessions`, removed with its chat session) and reopens it with `--session-id`; Pi resumes through its last completed message, so a reply streaming at a crash is lost (`docs/spikes/pi-rpc.md` §3b).
- **Crash.** A killed host leaves the Pi run `interrupted` on reopen, with no post checkpoint and no rewind (§9.5); nested commands are rewound by their own rows. Pi writes the project only through the bridge, and an approval it was waiting for existed only in the dead host's memory: the reopened runtime has no endpoint for it, a reopened Pi session does not ask again, and nothing of it ran.

### 9.8 Local server: provider selection and workspace binding

Implemented in `packages/server/src/local/provider.ts`, `packages/server/src/pi/session-provider.ts`, `packages/server/src/pi/agent-dir.ts` and `packages/server/src/pi/probe.ts`; ADR 0004 and ADR 0008 record the choices.

**Provider selection.** `BANGENT_PROVIDER=fake|pi` picks the chat provider; unset is `fake`, the stub that runs nothing; any other value stops the server with the reason. `pi` runs every chat on Pi's agent directory, the `platform` project under the workspace root (`PI_CODING_AGENT_DIR` overrides it; ADR 0008, 0014): `models.json` says which providers exist and holds their keys, `settings.json` names the default model, as in `pi docs/configuration.md`. The server reads no provider variable; `BANGENT_PI`, `BANGENT_PI_MODEL` or `BANGENT_PI_AGENT_DIR` set stops it at start, naming what replaces each. `docs/local-auth.md` covers keys. At start, and whenever `models.json` or `settings.json` change (size, mtime or inode), the server asks Pi what it makes of them: `pi --mode rpc --offline --no-session` with no tools answers `get_state` (the model a new session starts on; provider `unknown` when there is none) and `get_available_models`, while `pi --list-models` beside it reports broken `models.json` entries. `/api/config` answers `{provider, requestedProvider, status, model?, agentDir?, error?, workspaceRoot, workspaceRootSource}`, `status` being `ready`, `needs-setup` (no usable model) or `unavailable` (the pinned Pi or `node` is missing, the tool socket path would be too long, a chat layer cannot be mounted (ADR 0010), or the runtime does not open). An explicit `pi` never becomes `fake`: when Pi has no model or cannot start, every chat run streams one `error` part, `Pi has no model: <reason>` or `Pi is unavailable: <reason>`, with no assistant text. A run that fails later streams Pi's own error text, literal keys of `models.json` redacted, and `/api/config` reports it as `error` until a run answers or the files change. The server logs one line at start, and again when the files change what it says, naming the model or why there is none; never a key.

**Applying a change.** A running Pi does not reread its files. Each chat's Pi host keeps the state it started on of `models.json`, `settings.json`, the instruction files and the skill and prompt directories (ADR 0009); a prompt to a chat whose idle host started on other files ends that host first, and the new one resumes the chat's Pi session (§9.7 Session). A prompt in progress is not cut. A resumed Pi session keeps its own model; a new chat takes the default.

**Real-model preflight.** `bun run pi:check` (`scripts/pi-check.ts`, not part of `bun test`) checks the platform project (`PI_CODING_AGENT_DIR`, else `<workspace root>/platform`) outside the server. It prints the directory and the provider ids in `models.json`, never a key; asks Pi for its model as the server does; with none it says so, prints `No network request was sent.` and exits 0; otherwise it runs the pinned Pi once in print mode (`--no-session --no-tools --no-context-files`, no extensions, skills, themes, MCP or approval, the allowlisted environment, not offline) with the prompt `Hi`, and reports the model and the elapsed milliseconds; a non-zero exit prints Pi's stderr. `bun scripts/smoke-local.ts` is the end-to-end check through the chat app, on the same agent directory.

**Workspace binding.** The main folder is `BANGENT_WORKSPACE_ROOT` (absolute only), else the user's data directory: `~/.local/share/bangent/workspaces` on Linux, `~/Library/Application Support/bangent/workspaces` on macOS, `%LOCALAPPDATA%\bangent\workspaces` on Windows. A main folder inside the Git repository that holds the server's working directory (the nearest of it and its ancestors with a `.git` directory or worktree file) stops the server at start, naming the repository: the user's files would mix into the product's repository, and Pi there would read its `AGENTS.md`. Each chat session (the request's `id`, a `SessionStore` id) runs on a layer of its own over the main folder (ADR 0010), `<dataDir>/layers/<session id>`, created on its first run. That directory is the session's Workspace root; the session id is also its Workspace id and lease holder. Pi runs in the main folder. Each command of the session runs with the layer mounted over the main folder (`RunSpec.overlay`), and the file tools see the same view (§9.6). At start the server mounts a test layer; when it cannot, `status` is `unavailable` with the reason. A session with a folder of its own from before layers keeps it: the root the runtime recorded, `<main folder>/<account id>/<session id>`, or `<main folder>/<session id>` for a session made before accounts. The runtime's data directory is `<dataDir>/rt`, Pi's per-chat state `<dataDir>/pi/<session id>` and Pi's agent directory is the `platform` project under the workspace root (`<workspace root>/platform`; `PI_CODING_AGENT_DIR` overrides it; ADR 0014), where `<dataDir>` is the directory of the server database (`BANGENT_DB`). `POST /api/chat` names the session's own files in `x-workspace`: its layer's `upper/`, or its folder. A session's Pi host starts on its first run and reopens its stored Pi session after a restart (§9.7 Session), so the same session finds its changes and transcript. Deleting a chat session removes its Pi session row, not its layer.

**Changes.** `GET /api/sessions/:id/changes` lists a session's changes against the main folder; `POST /api/sessions/:id/changes/apply` `{ paths?, overwrite? }` lands them in it and `POST /api/sessions/:id/changes/discard` `{ paths? }` drops them from the layer (ADR 0010). Each answers the changes left; a session that runs on no layer lists none. Apply and discard answer `503 unavailable` when the provider runs no layers, `404 no-layer` for a session with a folder of its own, `409 chat-running` while the session answers, and `409 layer-conflict` with `conflicts` when main changed a path too; nothing is applied then.

**Stop.** `POST /api/chat/:runId/stop` answers `{ok: true, stopped}` (`stopped: false` for a run that already ended; 404 for an unknown run). It calls `SandboxProvider.stop`: the Pi provider sends `abort`, waits up to 5 s for Pi to settle, then closes the host, which ends Pi's stdin and kills its process group if it has not exited within 5 s more; a nested command and any pending approval end with it, and nothing pending runs. The run store then ends the run with `finish` `interrupted` if the provider had not. When the provider can stop runs, a dropped `POST /api/chat` stream stops its run the same way, which is what `useChat().stop()` does; a resumed `GET` stream that drops does not. The next prompt in the session waits for the stopped host to give the workspace up, then starts a new host on the same Pi session.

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
3. **A Workspace is a real directory.** It is the project directory or a chat's layer (ADR 0010), which the user can always see. Checkpoints are directory snapshots (reflink, then hardlink between snapshots, then copy); rewind is an atomic directory switch. This is the same on Linux, macOS and Windows. The cost is that snapshot time scales with file count, not change size (§6). An overlay exists only as a chat command's view of the main folder, mounted for that command in a namespace of its own and gone when it ends.
4. **Commands are argv, not shell strings.** The Executor runs `execve(argv)` and never builds a shell string, so no argument is ever reinterpreted by a shell. This supersedes the earlier `CommandSpec.command` passed to `$SHELL -l -c`. A caller that needs shell syntax passes the shell in argv itself.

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
| T6 | Paths outside the project unchanged | a command writes `~/.config/x`, `~/.npm/y` and exports a variable; after rewind all three are as the command left them |
| T7 | External database and global install unchanged | a row inserted into a database outside the project and a global package installed after a checkpoint are still present after rewind |
| T8 | Symlinks | a link inside the project and a link pointing outside are restored as links with their targets; the outside target is not touched; on Windows without Developer Mode the expected privilege error is reported [R27] |
| T9 | No whole-machine rollback | a file created outside the project after a checkpoint survives a rewind; no path outside the project root and its staging sibling is opened for writing during rewind |
| T10 | Destructive command approved | `rm -rf build` shows the approval row with the exact command and cwd; Enter approves; a `before-approved-command` checkpoint exists; the command runs once |
| T11 | Destructive command rejected | Escape rejects; `start` is never called; the directory is unchanged; the agent receives the rejection |
| T12 | Static-inspection caveat | `bash -c "$(printf 'rm -rf build')"` is documented as not flagged; the test asserts the current behaviour so a change is noticed, not that it is safe |
| T13 | One writer | a second session binding the same workspace gets `workspace_busy`; two commands in one session run concurrently; a start during a checkpoint gets `checkpoint_in_progress` |
| T14 | Crash recovery | killing the server mid-checkpoint leaves no history row and the `.tmp` is removed at startup; killed during a command, the tree is gone and the run is `interrupted` |
| T15 | Rewind atomicity | crashes injected at each intent phase leave the root as exactly the old or the new tree, never absent, never mixed; on Windows an open file handle makes the rewind fail with `switch_failed` and the project unchanged |
| T16 | Snapshot verification | changing a snapshot file makes `verify` report it and makes a rewind to that checkpoint fail with `checkpoint_corrupt`; a file edited between the two passes causes a retry, then `workspace_unstable` |
| T17 | Hardlink safety | after a checkpoint, an in-place append to a workspace file leaves every snapshot unchanged on every tier |
| T18 | Snapshot tiers | 1,000 and 10,000 files of 1 KiB per tier available on the host; results recorded with filesystem, OS and tier, and compared with §6.1 |
| T19 | Default exclusions | with no config, a checkpoint of a tree containing `node_modules`, `dist`, `build`, `out` and `.cache` at the root and in a nested package has none of them in its manifest, and `pruned` counts each once |
| T20 | `.git` at root and nested | a root `.git` directory, a submodule `.git` file and a nested repository's `.git` directory are absent from the manifest; no file inside any of them is opened (asserted with an access-recording filesystem or by making them unreadable) |
| T21 | `.gitignore` ignored path | `*.log` and `tmp/` in a root `.gitignore`, and a pattern in a nested `.gitignore`, keep the matching paths out of the manifest; `.gitignore` files themselves are included |
| T22 | Negation | `*.log` with `!keep.log` includes `keep.log`; `logs/` with `!logs/keep.log` does not include it, because the parent is excluded |
| T23 | Config override | `{"exclude": ["coverage"]}` includes `node_modules` and `dist` and excludes `coverage`; `{"respectGitignore": false}` includes `.gitignore`d files; an unknown key fails with `checkpoint_config_invalid` and no checkpoint is written |
| T24 | Config cannot remove `.git` | `{"exclude": [], "respectGitignore": false}` and a config listing `.git` both leave every `.git` out of the manifest |
| T25 | Not retroactive | a checkpoint taken with `dist` excluded, then a config that includes it: a rewind to the earlier checkpoint leaves the live `dist` as it is and does not materialise one |
| T26 | Excluded paths through rewind | after a rewind, every excluded path (`node_modules`, a `.gitignore`d file, `.cache`) is byte-identical to before the rewind, with the same file ids |
| T27 | `.git` byte-identical after rewind | `HEAD`, `index`, `refs/` and every other file under `.git` (root and nested) hash identically before and after a rewind; no git command is run (asserted by a `PATH` with a failing `git` shim) |
| T28 | Working tree may differ from `HEAD` | commit, edit, checkpoint, commit again, rewind to the checkpoint: the files match the checkpoint, `git status` reports changes, `git log` is unchanged |
| T29 | Checkpoint p50 | 9 runs each of the three §6.1 cases (1k all included; 10k with 9k in `node_modules` and no policy; 10k with default exclusions) on the real checkpoint path; p50 recorded with filesystem, OS and tier; the 10k-with-exclusions p50 is compared with the 150 ms budget |
| T30 | Carry failure leaves the project unchanged | a carry path blocked by a file in the target (`carry_conflict`), and on Windows an open handle inside `.git` (`carry_failed`), both stop the rewind before the switch with the project and its `.git` unchanged; crashes injected at each carry phase never lose a `.git` |
| T31 | Interactive run | a process answers two lines written to `Run.stdin` and exits normally after `stdin.end()`; a process that ignores EOF keeps running; `stdin` is `null` by default |
| T32 | Idle timeout | a silent process is ended with exit `timeout`, reason `idle-timeout`, and no process of its group remains; output resets the clock, input does not; a wall-clock `timeoutMs` keeps reason `timeout` |
| T33 | Protocol channel | a single 100 KB message arrives whole, `bytes` 102401, not truncated, while the other stream stays display output; a message past `limitBytes` is never delivered in part and sets `truncated` and `error` |
| T34 | Agent-host lease | three nested commands started together complete one after another with their own pre and post checkpoints; another workspace runs in parallel; a different holder gets `workspace_busy` naming the holder with no checkpoint; after the agent ends the lease is gone |
| T35 | Lease after a crash | `SIGKILL` with an agent host and a nested command running: on reopen both are `interrupted`, only the nested command is rewound, the lease is released and a new agent host acquires the workspace |
| T36 | Tool bridge lifecycle | an agent reaches its endpoint through its environment; the socket is `0600` in a `0700` directory; after exit, cancel, a failed post or a failed start the socket is gone and `closed` is audited; an old token against a newer run is `401` and audited; after `SIGKILL` the socket refuses connections and the next open removes it |
| T37 | Tool bridge bash | `printf hello` returns exit 0 and `hello`; `sh -c`, `rm`, `sed -i`, `find -exec` and a path get `approval_required` with no checkpoint; a `pending` hook gets `202` and nothing runs; a small output cap truncates; a short timeout ends with `SIGTERM` and no group member left; four requests in flight complete one after another; `cpuSeconds: 1` on a busy loop is `limit_exceeded` with exit `limit`/`SIGXCPU`, distinct from a timeout, no group member left; a group at 2× `memoryBytes` is `limit_exceeded` with exit `limit`/`memoryBytes` and the applied `memory`, and one at 0.8× completes with `200`; a memory sampler failure mid-run is `limit_unavailable` with its reason, no group member left; a limit above the server's hard limit is `limit_unavailable` naming it, and nothing runs; a non-positive limit is `invalid_request` before approval |
| T38 | Tool bridge files | write/read/edit round trip with no temporary file left; absolute, `..`, symlink file and symlink directory fail with distinct codes and touch nothing outside; a file over the limit is `file_too_large` |
| T39 | Memory watchdog | one process at 2× `memoryBytes` ends with exit `limit`/`memoryBytes`, termination `memory-limit` with the crossing sample; two children at 0.7× each are terminated together (3 members); a process at 0.8× exits 0 and sampling stops at its end; a timeout and a memory overrun started together each report their own; an allocation over the `RLIMIT_AS` backstop is `exited` code 1, not `limit`; an unreadable and an empty `procRoot` end a live run with `limit-unavailable` and its reason, while a run that exits before the first sample keeps its exit; no group member is left in any case |
| T40 | Pi on the bridge tools | real Pi with the fake provider is offered exactly `bash`, `edit`, `read`, `write`; a write then read and a read-only `cat` round-trip with the file in the project, a nested run with pre and post for `cat` and the agent's post; absolute, `..`, symlink file and directory and `.git` paths reach the model as the bridge's code and message with nothing changed; an approved `sh -c` is one nested run with pre and post that rewinds; a cancelled one runs nothing, adds no run or checkpoint, and the model sees `approval_required`; through `/api/chat` the approval arrives as `data-approval` and is answered once |
| T41 | Crash waiting for approval | `SIGKILL` of the host while Pi waits on `confirm`: the run is `interrupted` with no post, no nested run, the old socket is gone, a reopened Pi session asks nothing, the old request and approval cannot be answered, the project is unchanged, and `pgrep -g` finds no Pi process |
| T42 | Chat layers | a command on a layer runs at the main folder's path as the user with no capability, sees main with the chat's changes, and leaves main unchanged; the file tools see the same view; two chats write one path side by side and each reads its own; apply lands a chat's changes, a path main changed since is a 409 conflict until applied with `overwrite` or discarded; a directory removed and remade replaces main's whole; a rewind of the layer restores its changes, whiteouts included (`test/layer/`, `test/local/changes.test.ts`) |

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
| R28 | git, `gitignore(5)`: pattern sources and precedence, `!` negation, no re-inclusion under an excluded parent, `info/exclude` and `core.excludesFile`: https://git-scm.com/docs/gitignore |

### 14.2 Local checks

Linux 6.12, x86_64, unprivileged user, in a fresh temporary directory.

| Id | Check | Result |
| --- | --- | --- |
| L1 | `cp --reflink=always ws/a r` on tmpfs | `failed to clone … Operation not supported` |
| L2 | `mkdir ws; echo one > ws/a; cp -al ws snap; echo two >> ws/a; cat snap/a` | prints `one` then `two`: an in-place write to a hardlinked workspace file changes the snapshot |
| L3 | `systemd-run --user --scope -p MemoryMax=64M true` | failed: no user bus in the check shell; delegated cgroups unverified |

### 14.3 Measurement

M1: 1,000 and 10,000 files of 1 KiB on ext4, Linux 6.12; wall time of `cp -al` (hardlink tree) and `cp -a` (copy tree) into a new directory on the same filesystem. `cp --reflink=always` failed on that host with `Operation not supported`. Results in §6.1.

M6: `bun scripts/bench-memory-sampler.ts 60`, 2026-11-27, Linux 6.12.117+deb13-cloud-amd64, x86_64, 4 vCPU, Bun 1.4.5, 235 processes on the host, default 250 ms interval, `memoryBytes` 256 MiB. Server-process CPU (`process.cpuUsage`) over the life of one run, with and without sampling: `sleep 1`: 35.9 ms (3.58 %) with 3 samples, against 15.3 ms (1.53 %) without; `sleep 60`: 1,340.6 ms (2.23 %) with 235 samples (3.92/s), against 50.9 ms (0.08 %) without; no sample after either run ended, and the script exited on its own after `close`. About 5.5 ms of CPU per sample at this process count.

M5: `bun run bench:workspace --dir ~/.cache` (ext4) three times and `bun run bench:workspace` (tmpfs) once, 2026-11-27, same host as M3 and M4, commit with the pack layout; ranges are over the three ext4 runs, each a p50 of 9. Per-phase times from an instrumented throwaway copy of the module run by the same script; the interleaved comparison alternated the per-file layout (commit `a3a4ab5`) and the pack layout run by run for 27 rounds on one project.

M4: 2026-11-27, same host as M3 (ext4 at 96 % use, shared VM). Per-phase times from a throwaway instrumented copy of `packages/server/src/workspace` run by `scripts/bench-workspace.ts`; syscall counts from `strace -f -tt -T -y` around one first and one repeat checkpoint; primitive costs (create, link, `syncfs`, `fsync`, pack write) measured in the same session over 9 rounds; the before/after comparison alternated the two module versions run by run for 27 rounds on one project.

M3: `bun run bench:workspace` (tmpfs at `/tmp`) and `bun run bench:workspace --dir <ext4 directory>`, 2026-11-27, Linux 6.12, x86_64, 4 vCPU, Bun 1.4.5, 1 KiB files, store on the same filesystem as the project, probed tier `hardlink` (reflink unsupported on both). Each "first" run opens a new data directory; each "repeat" run edits one file and checkpoints the same workspace. The host is a shared VM: an earlier run of the same command measured 0.127 s / 0.093 s (tmpfs) and 0.231 s / 0.132 s (ext4) for the 10k-with-exclusions case. Results in §6.1.

M2: p50 of 9 runs, 1 KiB files, ext4, Linux 6.12, full-copy tier (`cp --reflink=always` reported `Operation not supported` on that host). Three projects: 1,000 files all included; 10,000 files with 9,000 under `node_modules` and no exclusions; the same 10,000 files with the default exclusions, so 1,000 included and 9,000 skipped. A first-checkpoint, full-copy proxy; it does not include hashing, manifest writing or the stability pass. Results in §6.1.
