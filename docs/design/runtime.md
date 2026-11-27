# Local runtime

Date: 2026-11-27
Status: proposed design. No implementation exists.

The runtime runs a personal agent's commands on the user's own computer. It is not a server, not a VM and not an E2B compatibility layer. It has two independent parts:

- **Workspace** owns state: a writable view over read-only, content-addressed history, with checkpoint, restore, rewind, branch, diff and gc.
- **Executor** owns execution: start a command, stream its output, feed its stdin, cancel it, enforce its time and resource limits, and keep its working directory inside the workspace.

A thin **Session** coordinator joins one Workspace mount to one Executor for one conversation. It owns lifecycle (§9) and is the only code that calls both.

Evidence: every statement about an operating-system primitive cites an entry in §15. `[R…]` is an official manual page, kernel document, or Apple or Microsoft document. `[L…]` is a local check with the commands to reproduce it. Statements without a citation are design decisions.

---

## 1. Scope

In v0:

- Workspace backends: `overlay` (Linux) and `snapshot` (macOS, Windows).
- Executor implementations: `local` (all three platforms) and `sandboxed` (Linux; macOS subject to open question 2).
- One user, one computer, one runtime process per data directory.

Not in v0:

- E2B or any remote executor. The Executor interface leaves room for one (§12); there are no E2B routes, no E2B wire contract and no compatibility matrix in this design.
- Virtual machines. Nothing in this design is a VM, and nothing may be described as one.
- Running code from a party other than the user (§8.1).

Relation to existing decisions. `AGENTS.md` states "One conversation is one sandbox. Never execute agent tools on the host", and ADR 0001 chooses E2B as the sandbox API. The `local` executor runs agent tools on the host by definition, so adopting this design needs those two texts changed first. That is open question 1 (§14).

Naming. `sandboxed` is the name of an implementation, not a security claim. Its exact boundary is in §6.2 and §8. Product text must describe what it does ("no network, writes limited to the workspace"), not call it a sandbox.

---

## 2. Terms

| Term | Meaning |
| --- | --- |
| Session | One conversation's runtime state: one workspace mount, one executor, zero or more commands. |
| Workspace | A named, linear history of checkpoints plus at most one live mount. |
| Checkpoint | An immutable, content-addressed tree of the workspace. Id: `ckpt-` + SHA-256 of its manifest. |
| Mount | The writable view a command sees: the head checkpoint as a read-only base, with writes captured separately. |
| View | What the Workspace hands the Executor so a command can reach the mounted tree (§4.3). |
| Command | One process tree started by an Executor. |

---

## 3. Shape

```text
product server (Bun)
  └─ Session coordinator ── one per conversation
       ├─ Workspace (overlay | snapshot) ── data dir: CAS, manifests, SQLite
       │     mount() → View
       └─ Executor (local | sandboxed) ── start(spec, View) → Command
```

- The runtime is a library inside the product server process. It has no network listener of its own.
- One runtime process owns one data directory. It takes an exclusive lock on `<data>/runtime.lock` at startup (`flock(2)` with `LOCK_EX|LOCK_NB` on Linux and macOS [R10]; `LockFileEx` with `LOCKFILE_EXCLUSIVE_LOCK|LOCKFILE_FAIL_IMMEDIATELY` on Windows [R27]). A second process fails with `runtime already running (pid N)`.
- Workspace knows nothing about processes. Executor knows nothing about checkpoints. The only shared type is the View.

---

## 4. Workspace interface

### 4.1 Operations

```ts
type WorkspaceId = string            // [a-z0-9-]{1,63}
type CheckpointId = string           // 'ckpt-' + 64 hex

interface Workspace {
  readonly backend: 'overlay' | 'snapshot'
  probe(): Promise<WorkspaceProbe>

  create(id: WorkspaceId, from?: CheckpointId): Promise<WorkspaceInfo>
  mount(id: WorkspaceId, holder: SessionId): Promise<Mount>
  checkpoint(mount: Mount, reason: CheckpointReason): Promise<HistoryEntry>
  restore(id: WorkspaceId, to: CheckpointId): Promise<HistoryEntry>
  rewind(id: WorkspaceId, toSeq: number): Promise<HistoryEntry>
  branch(from: CheckpointId, newId: WorkspaceId): Promise<WorkspaceInfo>
  diff(a: CheckpointId, b: CheckpointId): Promise<DiffEntry[]>
  history(id: WorkspaceId): Promise<HistoryEntry[]>
  gc(policy: GcPolicy): Promise<GcReport>
  delete(id: WorkspaceId): Promise<void>
}

interface Mount {
  readonly workspace: WorkspaceId
  readonly holder: SessionId
  readonly base: CheckpointId
  readonly view: View
  unmount(mode: 'keep' | 'discard'): Promise<void>
}

type CheckpointReason = 'pause' | 'idle' | 'manual' | 'close' | 'recovery'

interface HistoryEntry {
  workspace: WorkspaceId
  seq: number
  checkpoint: CheckpointId
  parentSeq: number | null
  reason: CheckpointReason
  consistency: 'quiescent' | 'frozen' | 'unverified'
  createdAt: string
  files: number
  bytesNew: number
  skipped: { path: string; kind: 'socket' | 'device' | 'reparse-point' }[]
  normalized: { path: string; change: 'setid-cleared' | 'xattr-dropped' | 'acl-dropped' | 'ads-dropped' }[]
}

type DiffEntry = {
  path: string
  change: 'added' | 'deleted' | 'modified' | 'type-changed' | 'mode-changed'
}

interface GcPolicy { keepPerWorkspace: number; viewCacheBytes: number; quarantineDays: number }
```

### 4.2 Behaviour and failures

| Operation | Precondition | Result | Failures |
| --- | --- | --- | --- |
| `create` | id unused | empty workspace, or one whose first entry is `from` | `workspace_exists`, `checkpoint_not_found` |
| `mount` | no current holder | a Mount on the head; fresh writable layer | `workspace_busy` (names the holder), `checkpoint_corrupt`, `backend_unavailable` |
| `checkpoint` | caller has made the tree quiescent or frozen (§9.5) | new history entry, head moved | `checkpoint_failed` (disk, I/O), `unsupported_file_type`, `workspace_unstable` (snapshot backend, §7.2) |
| `restore` / `rewind` | not mounted | appends an entry pointing at an older checkpoint; history is never rewritten | `workspace_mounted`, `checkpoint_not_found` |
| `branch` | `from` exists, `newId` unused | new workspace, shares content, copies nothing | `workspace_exists` |
| `diff` | both exist | manifest comparison, no file contents read | `checkpoint_not_found` |
| `gc` | — | removes unreachable objects | never removes anything reachable from a root (§7.3) |
| `delete` | not mounted | history and workspace row removed; objects become gc-eligible | `workspace_mounted` |
| `unmount('keep')` | — | discards the writable layer; head unchanged. Called after a checkpoint. | — |
| `unmount('discard')` | — | same, with the intent recorded as discarding uncheckpointed writes | — |

The writable layer never becomes history by any path other than `checkpoint`. There is no "adopt" operation.

### 4.3 View

```ts
type View =
  | { kind: 'path'; root: string }                                   // a host directory
  | { kind: 'linux-mountns'; root: string; holder: ProcessRef }      // a mount visible only inside a namespace
```

- `path`: the tree is an ordinary host directory. Used by the `snapshot` backend.
- `linux-mountns`: the tree is an overlayfs mount inside a user and mount namespace held open by a holder process (§7.1). `root` is the mount point as seen inside that namespace. A command reaches it by joining the holder's user and mount namespaces before it executes [L2].
- `ProcessRef` is a pid plus its start time from `/proc/<pid>/stat`, so a reused pid is never mistaken for the holder.

Each Executor declares the view kinds it accepts. `start` with an unsupported kind fails with `view_unsupported`. Neither side branches on the other's implementation name.

---

## 5. Executor interface

### 5.1 Operations

```ts
interface Executor {
  readonly kind: 'local' | 'sandboxed'        // 'remote' reserved (§12)
  readonly views: View['kind'][]
  probe(): Promise<ExecutorProbe>
  start(spec: CommandSpec, view: View): Promise<Command>
}

interface ExecutorProbe {
  available: boolean
  missing: { primitive: string; fix: string }[]   // empty when available
  limits: { [K in keyof Limits]: 'enforced' | 'unavailable' }
  boundary: { filesystem: 'none' | 'workspace-writes' ; network: 'host' | 'none' | 'optional' ; home: 'visible' | 'hidden' }
}

interface CommandSpec {
  argv: string[]                      // argv[0] resolved via PATH inside the command's environment
  cwd: string                         // relative to the workspace root; '' is the root
  env: Record<string, string>         // complete environment; nothing inherited implicitly
  stdin: 'pipe' | 'closed'
  limits: Limits
  network?: 'none' | 'host'           // sandboxed only; default 'none'
}

interface Limits {
  wallTimeoutMs: number               // required; 0 = none
  cpuSeconds?: number
  memoryBytes?: number
  maxProcesses?: number
  fileSizeBytes?: number
}

interface Command {
  readonly id: string
  readonly pid: number
  readonly stdout: ReadableStream<Uint8Array>
  readonly stderr: ReadableStream<Uint8Array>
  writeStdin(data: Uint8Array): Promise<void>
  closeStdin(): Promise<void>
  cancel(): Promise<void>             // idempotent
  suspend(): Promise<void>            // §9.5; fails with 'suspend_unavailable' where unsupported
  resume(): Promise<void>
  readonly exit: Promise<Exit>
}

type Exit =
  | { kind: 'exited'; code: number }
  | { kind: 'signaled'; signal: string }
  | { kind: 'timeout' }
  | { kind: 'cancelled' }
  | { kind: 'limit'; limit: 'cpu' | 'memory' | 'processes' | 'file-size' }
  | { kind: 'lost' }                  // the runtime restarted while it ran (§9.3)
```

### 5.2 Behaviour and failures

- **Start.** Validates the spec, applies limits, starts the process tree, resolves once the process exists. Failures, all before any process runs: `executor_unavailable` (with `missing`), `limit_unavailable` (names the limit), `view_unsupported`, `cwd_outside_workspace`, `cwd_not_directory`, `spawn_failed` (with errno or Win32 error).
- **Limits.** Every limit in `spec.limits` is enforced or the start fails with `limit_unavailable`. A limit is never silently dropped. `probe().limits` tells the caller in advance. §6.3 lists what each platform enforces and how.
- **Working directory.** `cwd` is normalised; absolute paths and `..` segments that leave the root fail with `cwd_outside_workspace`. The resolved directory, following symlinks as seen through the view, must lie inside the root. This fixes where the command starts. Under `local` it does not stop the command from leaving the directory afterwards (§8.3).
- **Streams.** stdout and stderr are separate byte streams with back-pressure. Output is not buffered beyond the stream's high-water mark; a consumer that stops reading eventually blocks the process on a full pipe, which is the expected behaviour of a pipe.
- **stdin.** With `stdin: 'pipe'`, `writeStdin` writes bytes in order and `closeStdin` sends EOF. With `'closed'`, stdin is `/dev/null` (Windows: `NUL`).
- **Timeout.** `wallTimeoutMs` runs from successful start. At expiry the executor terminates the whole process tree (§6.3, "tree kill") and `exit` resolves with `timeout`.
- **Cancel.** Terminates the whole process tree; `exit` resolves with `cancelled`. Calling it after exit is a no-op.
- **Tree termination order.** Ask first, then force: `SIGTERM` to the tree, 2 s grace, then `SIGKILL` (Linux, macOS); `TerminateJobObject` directly on Windows, which has no graceful equivalent for arbitrary processes.
- **Exit precedence.** If several causes race, the first one recorded wins, in the order cancel, timeout, limit, natural exit.
- **Environment.** The command receives exactly `spec.env`. The executor adds nothing from the runtime's own environment (§10.2).

---

## 6. Executor implementations

### 6.1 `local`

A direct child process of the runtime.

- **Linux.** Spawned through `setpriv --pdeathsig KILL` so the tree dies if the runtime dies [R12] [L4]. With a `linux-mountns` view it first joins the holder's user and mount namespaces with credentials preserved (`nsenter --preserve-credentials --user --mount --target <holder>` [R13] [L2]), then clears its inheritable capabilities and bounding set (`setpriv --inh-caps=-all --bounding-set=-all` [R12]; to be confirmed by V2). Inside that user namespace the command runs as uid 0 mapped to the real user [L2]; it holds no capabilities after the drop. A new session and process group are created for tree termination.
- **macOS.** `posix_spawn` with a new process group. No parent-death signal exists, so orphans are cleaned at the next start (§9.3).
- **Windows.** The process is created suspended, assigned to a fresh Job Object, then resumed. The job has `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, so all processes in it end when the runtime's last handle closes, including when the runtime crashes [R23] [R24]. Child processes join the job by default; processes created through `Win32_Process.Create` or with breakaway flags do not [R22], and v0 does not set the breakaway limits.

Boundary: **none**, except the start directory. The command runs as the user, sees the user's whole home directory, every file the user can read or write, the user's network and every service listening on loopback [L2]. `local` must never run code that the user would not run themselves (§8).

### 6.2 `sandboxed`

**Linux: bubblewrap.** `bwrap` creates a new mount namespace whose root is an empty tmpfs, and optionally new user, ipc, pid, network and uts namespaces [R8]. sandboxed uses:

| bwrap option | Purpose | Source |
| --- | --- | --- |
| `--unshare-all` | new user, ipc, pid, net, uts and (if possible) cgroup namespaces | [R8] |
| `--share-net` | only when `spec.network === 'host'` | [R8] |
| `--ro-bind /usr /usr` and the `/bin`, `/lib*`, `/etc` equivalents needed to run tools | read-only system | [R8] |
| `--bind <view root> /workspace` | the only writable host path | [R8] |
| `--tmpfs /tmp`, `--proc /proc`, `--dev /dev` | private scratch, proc, minimal dev | [R8] |
| `--tmpfs /home/user` or `--bind <profile> /home/user` | home is never the real home | [R8] |
| `--chdir /workspace/<cwd>` | start directory | [R8] |
| `--clearenv` then `--setenv` per variable | exact environment | [R8] |
| `--die-with-parent` | tree dies with the runtime (uses `PR_SET_PDEATHSIG`) | [R8] [R11] |
| `--new-session` | no access to the controlling terminal (bwrap's notes cite CVE-2017-5226) | [R8] |

The PID namespace makes the tree killable as a unit: bwrap runs a minimal pid 1 and the namespace ends when it exits [R8].

With a `linux-mountns` view, bwrap is started after joining the holder's namespaces, so the overlay is in the mount namespace bwrap copies, and is then bind-mounted to `/workspace`. bwrap's own overlay options must not be used on the same upper directory: overlayfs forbids two mounts sharing an upper or work directory [R1, "Sharing and copying layers"]. Running bwrap inside a joined user namespace is a required verification before implementation (V1, §15.3).

Requirements: `bwrap` installed (not present on the reference host [L1]); unprivileged user namespaces allowed. On Ubuntu 24.04 and later, AppArmor restricts unprivileged user namespaces to confined programs with a `userns` rule, which affects bwrap unless a profile allows it [R18] [R19]. The probe tests by actually creating a namespace, not by reading sysctls.

Boundary on Linux:

- Filesystem: writes reach only `/workspace` (the view) and private tmpfs; the real home is not mounted; reads reach only the read-only system paths that were bound.
- Network: none unless `network: 'host'`, which shares the host network namespace including loopback services.
- Processes: separate pid namespace; host processes are not visible. New network and pid namespaces behave as expected for an unprivileged user on the reference host [L3] [R4].
- Not provided: a separate kernel. The command uses the host kernel and its system-call surface; a kernel bug reachable from a user namespace is reachable from here. No seccomp filter in v0.

**macOS: `sandbox-exec`.** Its manual page marks the command DEPRECATED and points developers to App Sandbox [R15]. Apple publishes no reference for the profile language it takes. Whether v0 relies on it at all is open question 2. If it ships:

- Profile: deny by default; allow reads of system paths needed to execute tools; allow writes only under the workspace root and a private temporary directory; deny network unless `network: 'host'`; deny reads of the user's home except the profile directory.
- Every rule is accepted only after verification V3–V5 (§15.3) on each supported macOS version; until then the macOS row of §6.3 says `local` only.
- Boundary when it ships: filesystem and network as listed. Same user, same kernel, no pid isolation.

**Windows: not available.** v0 has no `sandboxed` executor on Windows. **Windows supports `local` only.**

### 6.3 Platform matrix

| | Linux | macOS | Windows |
| --- | --- | --- | --- |
| Workspace backend | `overlay` | `snapshot` | `snapshot` |
| `local` | yes | yes | yes |
| `sandboxed` | yes, with bwrap and user namespaces | only if open question 2 says yes and V3–V5 pass; otherwise `local` only | no: `local` only |
| Tree kill | process group (`kill(2)` to `-pgid` [R21]); pid namespace under bwrap [R8] | process group (`kill(2)` to `-pgid` [R17]) | Job Object (`TerminateJobObject`) [R22] |
| Dies with runtime | `setpriv --pdeathsig` / `--die-with-parent` | no (cleaned at next start) | `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` |
| Suspend / resume | cgroup `cgroup.freeze` when a delegated cgroup exists [R2]; else `SIGSTOP`/`SIGCONT` to the process group | `SIGSTOP`/`SIGCONT` to the process group | unavailable |

Limits:

| Limit | Linux | macOS | Windows |
| --- | --- | --- | --- |
| `wallTimeoutMs` | runtime timer + tree kill | same | same |
| `cpuSeconds` | `RLIMIT_CPU`: `SIGXCPU` at the soft limit, `SIGKILL` at the hard limit [R5]. Set soft = hard. Per process, inherited by children [R5], so a tree can use more than the limit in total. | `RLIMIT_CPU` [R16]. Same per-process caveat. | `JOB_OBJECT_LIMIT_PROCESS_TIME`: user-mode time per process [R24]. |
| `memoryBytes` | `memory.max` of a cgroup v2 [R2], in a scope delegated by systemd (`MemoryMax=`, `Delegate=`) [R20]. `unavailable` without a delegated cgroup. Not `RLIMIT_AS`, which caps address space, not memory use [R5]. | **unavailable**: macOS documents no `RLIMIT_AS`, and `RLIMIT_RSS` only makes the system prefer to take memory from the process [R16]. | `JobMemoryLimit` (committed memory for the job) [R23]. |
| `maxProcesses` | `pids.max` of the same cgroup [R2]; `unavailable` without one. Not `RLIMIT_NPROC`, which counts all processes of the real user [R5]. | unavailable (`RLIMIT_NPROC` is per user id [R16]) | `JOB_OBJECT_LIMIT_ACTIVE_PROCESS` [R24] |
| `fileSizeBytes` | `RLIMIT_FSIZE` [R5] | `RLIMIT_FSIZE` [R16] | unavailable |
| CPU rate (share of a core) | not in v0 | not in v0 | not in v0 (Job CPU rate control exists [R26]; deferred so all platforms agree) |

On Linux the cgroup path is only available when the runtime runs inside a systemd user session that can create a delegated scope. The reference host had none in the shell used for checks [L5], so this path waits on V6; the probe reports it.

### 6.4 Unavailable means fail

When a requested executor, limit or view is unavailable, `start` fails before running anything, and the probe names the missing primitive and the fix (`install bubblewrap`, `allow unprivileged user namespaces for bwrap`, `run inside a systemd user session`). The runtime never substitutes `local` for `sandboxed`, never drops a limit, and never swaps the Linux workspace backend.

The reason is that every fallback here is a silent widening of what a command can touch. A caller who asked for no network and got the host network, or asked for 2 GiB and got no cap, has lost a property it was relying on without any signal. The product may offer `local` explicitly to the user after a `sandboxed` failure; it is a new, visible choice, not a downgrade.

---

## 7. Workspace v0

### 7.1 `overlay` (Linux)

Layout per mount, all under `<data>/mounts/<session>/`, mode 0700: `upper/`, `work/`, and the mount point `merged/`. The lower layer is `views/<ckpt>/`, a read-only materialisation of the head checkpoint shared by every mount of that checkpoint.

Mount:

1. Acquire the workspace lease (§9.6).
2. Materialise `views/<ckpt>` from the manifest and blobs if absent, verifying every blob's hash while copying. A mismatch fails with `checkpoint_corrupt`; there is no fallback to an older or empty tree.
3. Create empty `upper/` and `work/` on the same filesystem.
4. Start the holder: a process in a new user namespace (mapping uid 0 to the real user) and a new mount namespace, which mounts `overlay` with `lowerdir=views/<ckpt>,upperdir=upper,workdir=work,userxattr` on `merged/` and then waits. Overlayfs may be mounted with `CAP_SYS_ADMIN` in the user namespace that owns the mount namespace since Linux 5.11 [R3]; `userxattr` makes it use `user.overlay.*` attributes, for unprivileged mounts [R1, "User xattr"]. Reproduced on the reference host [L2].
5. Return `{kind: 'linux-mountns', root: <merged>, holder}`.

Properties this relies on, from the kernel documentation:

- Writes go to the upper layer; the lower is never modified. Deletions are recorded as whiteouts, a character device 0/0 [R1, "whiteouts and opaque directories"], which an unprivileged mount creates in the upper directory [L2].
- The lower and upper trees must not be changed while mounted, or behaviour is undefined [R1, "Changes to underlying filesystems"]. They live under the runtime's private 0700 data directory and nothing else writes them.
- The upper filesystem must support `user.*` xattrs and `d_type`; NFS is not suitable [R1, "Upper and Lower"]. The probe checks the data directory's filesystem.

Visibility: the merged tree exists only inside the holder's namespace [L2]. The user's own editor cannot open it at its path. This is open question 3.

Checkpoint: the Session suspends the session's commands (§9.5), then a capture process joined to the holder's namespaces walks `merged/` and streams the tree to the runtime (§7.3). Unmount: the holder exits; the mount disappears with its namespace; `upper/` and `work/` are deleted (after a checkpoint) or moved to quarantine (§9.3).

### 7.2 `snapshot` (macOS, Windows)

The workspace is an ordinary directory, `<data>/workspaces/<id>/live/`, handed out as `{kind: 'path'}`. There is no overlay and no lower layer: the live directory is the whole tree.

- **Checkpoint.** Two passes. Pass 1 walks `live/`, hashes every regular file into the CAS (§7.3) and records each entry's size and modification time. Pass 2 stats every entry again. If anything changed between the passes, repeat, up to three times, then fail with `workspace_unstable`. The entry is recorded with `consistency: 'unverified'` unless the commands were suspended and nothing else is known to write the directory.
- **Materialise.** Write the tree into `<data>/workspaces/<id>/staging-<ckpt>/`. On APFS each file is cloned (`clonefile(2)`, copy-on-write; files only, since cloning directories is strongly discouraged [R14]; same-volume requirement surfaces as `EXDEV` [R14]). On a ReFS volume, such as a Dev Drive, Windows 11 24H2 and later performs block cloning in supported copy operations [R28] [R29]. Elsewhere, a full copy.
- **Restore / rewind / mount on a new head.** Materialise to staging, then swap it with `live/`:
  - macOS: `renamex_np` with `RENAME_SWAP`, which swaps atomically on file systems that support it [R30]. Where unsupported, the two-step swap below.
  - Windows: `MoveFileEx` cannot replace an existing directory [R31], so the swap is two renames: `live` → `old-<seq>`, then `staging` → `live`, recorded as an intent row in SQLite before the first rename. Recovery completes or rolls back the intent (§9.7).
- **Writes from outside.** Anything that can write the directory (the user's editor, a sync client, an antivirus) can change it during a checkpoint. The two-pass check detects most such changes; it cannot detect a change that is reverted between passes.

What works, what is best effort, where rewind is not guaranteed:

| Capability | `snapshot` backend |
| --- | --- |
| Checkpoint with all commands suspended and no outside writer | works; `consistency: frozen` |
| Checkpoint while something else writes the directory | best effort: two-pass detection, then `workspace_unstable`; may still capture a mixed state the detection missed (`unverified`) |
| Checkpoint on Windows while commands run | not possible: Windows has no suspend in v0 (§6.3), so the Session refuses with `checkpoint_requires_idle` |
| Diff, history, branch, gc | works (manifest-only) |
| Restore / rewind while no process has files open in `live/` | works |
| Restore / rewind on Windows while any process has a file or directory open inside `live/` | fails: the directory rename fails; the workspace stays on its current head; nothing is half-restored |
| Restore / rewind on macOS where `RENAME_SWAP` is unsupported | works, with a two-rename window covered by the intent row |
| Fidelity of a rewound tree | best effort: macOS extended attributes and ACLs, Windows alternate data streams, ACLs and attributes are not captured (`normalized`); Windows symbolic links restore only with Developer Mode or elevation [R32], otherwise the restore fails with `symlink_privilege_required` |

**Rewind is not guaranteed on macOS or Windows.** It is guaranteed only for checkpoints recorded `frozen`, restored while no process holds files in the workspace, with no symbolic links on Windows without Developer Mode, and only for file contents, names, types, modes and modification times.

### 7.3 Content addressing, diff, gc

Shared by both backends.

- **Blob:** the bytes of one regular file, at `cas/blobs/<aa>/<sha256>`, read-only.
- **Manifest:** canonical JSON (sorted keys, UTF-8, no insignificant whitespace) listing every entry in byte order of path: `path` (relative, no `..`), `type` (`file`, `dir`, `symlink`, `hardlink`, `fifo`), `mode` (`st_mode & 0o7777`; on Windows `0o644`/`0o755` from the read-only attribute and executable extension), `mtimeNs`, and `size` + `blob` for files, `target` for links, `xattrs` (`user.*` only, Linux). The manifest is a deterministic encoding of PAX tar headers; exporting a checkpoint emits the byte-identical canonical tar. The tar is not stored.
- **Checkpoint id** = SHA-256 of the manifest bytes. Identical trees share one checkpoint.
- **Entries not captured:** sockets (skipped), devices (checkpoint fails with `unsupported_file_type`; the commands cannot create them under either executor's normal use, so their presence indicates something unexpected), Windows reparse points other than symlinks (skipped). setuid/setgid bits cleared; `security.*`, `trusted.*`, ACLs dropped; all listed in the entry.
- **Write order:** each blob and the manifest are written to `cas/tmp/<uuid>`, `fsync`ed, renamed into place, and the parent directory `fsync`ed [R6] [R7]. On macOS, `F_FULLFSYNC` is used because `fsync(2)` there does not ask the drive to flush its cache [R33]. On Windows, `FlushFileBuffers` then `MoveFileEx` with `MOVEFILE_WRITE_THROUGH` [R34] [R31].
- **Diff:** compares two manifests by path.
- **GC roots:** every workspace head; the last `keepPerWorkspace` entries of each workspace (default 20); the base checkpoint of every live mount; the target of every unfinished restore intent. GC takes the store's exclusive lock, so it never overlaps a checkpoint, materialisation or mount; checkpoints and mounts take it shared. Sweep order: unreachable manifests, then blobs no surviving manifest names, then views not used by a mount and beyond `viewCacheBytes`, then quarantine older than `quarantineDays` (default 7), then `cas/tmp/*`.

### 7.4 LayerFS: the model, not the v0 dependency

The Workspace follows LayerFS's model: one store of immutable, content-addressed snapshots; writable workspaces over committed history whose writes go to their own overlay until a commit; branches that fork history without copying [R35, "How it works"] [R36, "Durable model", "Workspace model"]. Its content-defined chunking lets a small edit to a large file cost the size of the edit [R36, "Content model"], which v0's per-file blobs do not.

It is not the v0 dependency:

1. **Durability.** LayerFS states that its Store "runs in its Disposable profile only, with no crash or power-loss durability", and that it should not be "the only copy of data you cannot rebuild" [R35, status note and "Use something else"]. The workspace history here is that copy, and §9.7 depends on fsync-ordered commits.
2. **FUSE.** The projection that serves a tree without copying it is a FUSE view run by a daemon with a FUSE helper per workspace [R35, "How it works"] [R36, "Projections and execution"]. That needs FUSE on every platform, which macOS and Windows do not ship. The non-FUSE projection writes the full snapshot to a host directory [R36], which is what the `snapshot` backend does with less machinery. The FUSE view also omits FIFOs, sockets, device nodes, set-id bits and separate atime/ctime [R35, "Prior art"].
3. **No deletion.** "Normal operations do not delete objects" [R36, "Content model"]; this design needs `gc` and `delete`.
4. **Churn.** 1.1.0 breaks code written for 1.0.0 and 2.0.0 is being developed on a separate branch [R35, status note]. The repository pins dependencies and spikes upgrades.

A LayerFS-backed `Workspace` can replace either backend later behind the same interface, after a spike that runs the §13 tests.

---

## 8. Threat model

### 8.1 Rule

**This design does not run untrusted code on the host.** Untrusted code is code from anyone other than the user: binaries or repositories of unknown origin, and commands an agent was led to run by content it fetched (prompt injection). Neither executor is a boundary against code that is actively hostile. Hostile code needs a separate kernel (a VM) or a remote machine, which v0 does not provide.

### 8.2 Assets and trust boundaries

| Asset | Where it lives |
| --- | --- |
| The user's files and credentials (`~/.ssh`, browser profiles, cloud CLIs, documents) | the user's home directory |
| Profile secrets (logins made inside sessions) | encrypted profile archive; plaintext only while a session uses it (§10.1) |
| Short-lived tokens | process environment of commands (§10.2) |
| Workspace contents and history | `<data>` |
| Local network services (the product server itself, databases, dev servers on loopback) | the host network |
| The runtime's own state and lock | `<data>`, the runtime process |

Boundaries:

- Product server ↔ runtime: same process; trusted.
- Runtime ↔ command: under `local`, none; under `sandboxed`, the namespace and mount boundary of §6.2.
- Command ↔ host kernel: never a boundary in this design.
- Runtime ↔ other processes of the same user: none. Any process of the user can read the data directory, signal commands, and read a command's environment (`/proc/<pid>/environ` is governed by a ptrace access check [R9]).

### 8.3 `local`

Can:

- start the command in the workspace;
- limit time and, where §6.3 says so, CPU, memory, processes and file size;
- terminate the tree on timeout or cancel (with the macOS orphan caveat of §6.1).

Cannot:

- keep the command in the workspace after it starts; it can `cd` anywhere;
- hide the home directory: the command reads and writes everything the user can, including `~/.ssh` and other credentials;
- restrict the network: the command reaches the internet and every loopback service, including the product server;
- hide other processes of the user, or stop the command from signalling or tracing them where the OS allows.

So `local` is for commands the user would type themselves.

### 8.4 `sandboxed`

Promises, on Linux (and on macOS only once V3–V5 pass):

- writes only inside the workspace view and private scratch;
- the real home directory is not visible;
- no network unless the spec asks for it, in which case the host network including loopback is shared;
- on Linux, a separate pid namespace.

Does not promise:

- protection against kernel bugs, or a separate kernel: it is not a VM;
- confidentiality of the read-only system paths bound into it (`/usr`, `/etc`);
- protection of the workspace from the command: the command can delete or corrupt the workspace; history is the defence (§8.5);
- resistance to resource exhaustion beyond the limits that §6.3 marks as enforced;
- on macOS: pid isolation, or any property beyond the verified profile.

### 8.5 What Workspace does not protect

- Writes since the last checkpoint: a crash or a `discard` loses them.
- Secrets written into the workspace by a command: they land in checkpoints in plaintext. v0 protects checkpoints by file permissions only (0600 files under a 0700 directory).
- Integrity against the user's own processes: anything running as the user can modify `<data>`.
- On `snapshot`: consistency against outside writers (§7.2).
- Durability beyond one disk: checkpoints are not backups; backups are §10.4.

---

## 9. Lifecycle

### 9.1 Session states

```text
          open
           │ lease workspace, mount head
           ▼
   ┌──► active ──no command for idleTtl──► idle ──idleTtl──► parked
   │      │  ▲                              │                  │
   │      │  └──────── command starts ◄─────┘                  │ open/resume
   │      │ pause                                              │
   │      ▼                                                    │
   │   paused (commands suspended, checkpoint taken)           │
   │      │ resume                                             │
   └──────┘                                                    │
   active ◄────────────────────────────────────────────────────┘
      │ close / delete
      ▼
   closed
```

| State | Meaning |
| --- | --- |
| `active` | mounted; commands may run |
| `idle` | mounted; no command running; timer started |
| `paused` | mounted; running commands suspended; a checkpoint of the frozen tree exists |
| `parked` | no mount, no processes; head checkpoint is the session's state; lease still held |
| `closed` | lease released; workspace kept or deleted per §10.3 |

| Event | From | Steps | To |
| --- | --- | --- | --- |
| open | — | lease, mount head | active |
| command starts | active, idle | executor start | active |
| last command exits | active | start idle timer | idle |
| idle timer (`idleTtl`, default 10 min) | idle | checkpoint (`quiescent`), unmount `keep` | parked |
| pause | active, idle | refuse new commands; suspend all commands; checkpoint (`frozen`, or `quiescent` if none ran) | paused |
| pause | paused, parked | none | unchanged (idempotent) |
| resume | paused | resume all commands | active |
| resume / open | parked | mount head | active (idempotent if already active) |
| close | any | cancel commands; checkpoint unless the writable layer is empty; unmount; release lease | closed |
| runtime starts | any recorded non-closed | §9.3 | parked |

Pause where suspend is unavailable (Windows): pause with running commands fails with `suspend_unavailable`; the caller cancels them or waits. Pause with none running works everywhere.

Idempotency: every transition runs under the session's operation lock, in arrival order. A second pause on a paused session returns success without a new checkpoint. Two concurrent resumes on a parked session mount once; the second sees `active`.

### 9.2 Unfinished commands

A command record holds the command id, session, pid, process-group or job identity, start time, the executor kind and the exit once known. It never holds argv or environment, which may carry secrets.

- A command running when the session closes is cancelled (`cancelled`).
- A command running when the runtime stops is never resumed: it is terminated (§9.3) and recorded `lost`.
- Commands are not replayed. The product decides whether to run them again.

### 9.3 Crash recovery

At startup, before any session opens:

1. Take the runtime lock (§3).
2. Delete `cas/tmp/*`.
3. Terminate leftovers: for each command record without an exit, if a process with the recorded pid and start time still exists, terminate its group (Linux, macOS; normally already gone by parent-death signal or bwrap on Linux); on Windows the job was closed with the old runtime. Record `lost`.
4. Terminate leftover holder processes by recorded pid and start time; their mounts disappear with them.
5. For each session that was not `closed`: move its writable layer (`upper/` + `work/` on `overlay`; on `snapshot`, nothing to move, see below) to `quarantine/<session>-<ts>/`, keep its lease, set it `parked` on its head.
6. Complete or roll back any restore intent (§9.7).

**No half-written workspace is adopted.** The writable layer after a crash reflects an arbitrary instant: commands were not suspended, so multi-file changes (a package install, a git commit) can be cut in the middle. After a power loss it may also hold files with no data at all: the kernel documents that without `fsync` there is no guarantee whether old, new or mixed data is seen after a crash, and that by default overlayfs does not fsync copied-up directories or metadata [R1, "Durability and copy up"]. Nothing in the layer was hashed or fsynced as a unit, so a torn layer cannot be told apart from a good one. Adopting it would make torn state the head, and every later checkpoint would keep it. The head checkpoint is the recovery point; the quarantine is kept for manual inspection and is never mounted.

On `snapshot` the live directory is the workspace itself. After a crash the runtime does not trust it: the next mount materialises the head into staging and swaps it in, and the previous live directory is moved to quarantine. A user who edited files outside the runtime between the last checkpoint and the crash finds them in quarantine.

### 9.4 One writer per workspace

- A workspace has at most one holder session, recorded as `workspace_leases(workspace PRIMARY KEY, session)` in SQLite. `mount` on a held workspace fails at once with `workspace_busy` and the holder's id. It does not queue: the caller should use the holding session.
- The lease belongs to the session and survives `parked` and runtime restarts; only `close` releases it.
- Within one session, commands may run concurrently; they are one writer from the Workspace's point of view.
- Concurrent messages to one conversation become commands in one session or a second `open` on the same workspace; the first is allowed, the second gets `workspace_busy`. Ordering prompts is the product's job.

### 9.5 Checkpoint and new commands

**Checkpoint rejects new commands; it does not queue them.** While a checkpoint runs, `start` on that session fails with `checkpoint_in_progress`. A queue would hold a command behind a full tree scan with no bound the caller controls, and a caller timing out would not know whether the command later ran. The caller retries after the checkpoint.

Sequence:

1. Session takes its operation lock; refuses new starts.
2. If commands run: `suspend` each (§6.3). Where suspend is unavailable, fail with `checkpoint_requires_idle`.
3. `Workspace.checkpoint` (shared store lock).
4. Unless the checkpoint is for a pause: `resume` each command.
5. Release the lock.

A checkpoint of suspended commands is `frozen`: crash-consistent, every completed write included, an in-progress multi-file change possibly cut. One with no running command is `quiescent`.

### 9.6 Store lock

A readers/writer lock in the runtime: checkpoint, materialise, mount, restore and backup take it shared; gc takes it exclusive. Only one runtime process exists per data directory (§3), so an in-process lock is sufficient.

### 9.7 Checkpoint atomicity and crash windows

The commit point is one SQLite transaction (WAL mode, `synchronous=FULL`) that inserts the checkpoint row if new, appends the history entry and moves the head. A checkpoint exists if and only if its history row exists.

| Crash during | State after restart | Recovery |
| --- | --- | --- |
| a blob or manifest temp write, before its rename | files in `cas/tmp/` | deleted at startup |
| after some blob renames, before the manifest rename | unreferenced blobs | removed by gc |
| after the manifest rename, before the commit | complete manifest, no history row | not adopted; removed by gc; head is the previous checkpoint; the operation reported no success |
| after the commit, before the caller hears | committed | normal; a retried checkpoint produces the same id |
| between checkpoint and the next mount (view materialisation) | partial `views/<ckpt>` | views are written to `views/.tmp-<uuid>` and renamed when complete; a partial one is deleted; the next mount materialises again and verifies hashes |
| `snapshot` restore between the two renames (Windows, or macOS without `RENAME_SWAP`) | intent row present; `live/` absent or old | if `staging` is complete (marker file plus row), finish the second rename; otherwise rename `old-<seq>` back to `live` and delete staging |
| profile flush | old archive intact, temp file left | temp deleted; changes since the previous flush lost (§10.1) |

Orphaned manifests are not adopted, even complete ones, so that there is exactly one way a checkpoint comes into existence.

---

## 10. Credentials

### 10.1 Profile volume

A profile is login state reused across sessions: `~/.config/gh`, `~/.claude`, `~/.npmrc`, `~/.ssh`, `~/.gitconfig` and the rest of a home directory built for the agent, never the user's real home.

- **Selection.** A session names a profile (`[a-z0-9-]{1,63}`) at open. Two sessions on the same profile share one plaintext copy, like two terminals on one home.
- **At rest.** `tar` of the profile tree, compressed, encrypted with AES-256-GCM under a per-profile data key; the data key is wrapped by a master key in `<data>/keys/master.key` (0600; on Windows an ACL for the user only). A fresh 96-bit nonce per write; associated data is `"bangent-profile\0" + name + "\0" + version`. Size cap 512 MiB; `.cache/` excluded; above the cap the flush fails with `profile_too_large` instead of truncating.
- **In use.** Decrypted into a 0700 directory: on Linux under `$XDG_RUNTIME_DIR` when it is a tmpfs, so plaintext never reaches disk; on macOS and Windows on disk under the data directory, because neither provides a per-user tmpfs by default. It is wiped when the last session using it closes or parks, and at startup.
- **Executor exposure.** Under `sandboxed` the profile is mounted as the command's home (§6.2). Under `local` the runtime sets `HOME` to the profile directory, but the command can still read the user's real home; under `local` the profile is a convenience, not a separation.
- **Flush.** When the last holder parks or closes, after its commands are suspended or gone: archive, encrypt, write `<version+1>.enc.tmp`, `fsync` (`F_FULLFSYNC` on macOS, `FlushFileBuffers` on Windows), rename, `fsync` the directory, commit the new version in SQLite. Also on explicit flush and graceful shutdown. Two previous versions are kept.
- **Crash.** Changes since the last flush are lost.

### 10.2 Short-lived environment injection

- Secrets enter a command only through `CommandSpec.env`, at process start. The runtime holds them for the duration of the `start` call and does not store them: not in SQLite, the workspace, checkpoints, the profile, or logs.
- The executor passes exactly that environment (bwrap `--clearenv` + `--setenv` [R8]; an explicit environment block elsewhere). Nothing is inherited from the runtime's environment.
- The tokens are meant to be short-lived and scoped. The runtime does not mint or refresh them.
- Exposure: while the command runs, any process of the same user that passes the ptrace access check can read its environment on Linux [R9]; under `local` that includes every other program of the user. This is a reason to pass only short-lived tokens.

### 10.3 Session deletion

- Deleting a session closes it and deletes its workspace (history, mount, quarantine); objects become gc-eligible.
- The profile is not touched.
- Explicit profile deletion refuses while any session holds the profile, then removes all archive versions and the wrapped data key, and wipes plaintext. Copies inside existing backups are not affected; the command says so.

### 10.4 Backup and restore

- Backup: SQLite online backup, then every object the backup's database references (objects are immutable; gc is blocked by the shared store lock), plus profile archives as ciphertext. `master.key` is excluded by default; an option includes it wrapped by a passphrase-derived key (scrypt).
- Restore: into an empty data directory, with the runtime stopped, with the original master key or the passphrase. Every restored session comes back `parked`. Without the key, workspaces restore and profiles fail to decrypt with a clear error.

### 10.5 Future, not in v0: credential broker

A host-side broker would hold long-lived secrets outside every command and hand a command a short-lived credential scoped to one tool and operation, or perform the operation itself. It would replace long-lived tokens in profiles and `env`. v0 has no broker and no endpoint for one; it needs its own design.

---

## 11. Data directory

Linux `$XDG_DATA_HOME/bangent/runtime`, macOS `~/Library/Application Support/bangent/runtime`, Windows `%LOCALAPPDATA%\bangent\runtime`. Directories 0700, files 0600 (Windows: ACL for the user).

```text
runtime.lock
state/runtime.sqlite
cas/{blobs,manifests,tmp}/
views/<ckpt>/            views/.tmp-<uuid>/
mounts/<session>/{upper,work,merged}/        (overlay)
workspaces/<id>/{live,staging-<ckpt>,old-<seq>}/   (snapshot)
profiles/<name>/<version>.enc
keys/master.key
quarantine/
logs/runtime.jsonl
```

Logs carry event names, ids, durations, byte counts and status. Never argv, environment or file contents.

---

## 12. Future executor: remote

A later server or multi-user deployment may add `kind: 'remote'`, with E2B as one implementation. The interface is ready for it:

- `start(spec, view)` already takes an opaque view; a remote executor would accept a new view kind (for example a checkpoint id to materialise remotely) and declare it in `views`.
- `Limits`, `Exit`, streams, `cancel` and `probe` carry no local assumptions.
- `ExecutorProbe.boundary` can express a remote machine.

Nothing else is specified for it in v0: no routes, no wire contract, no compatibility claims.

---

## 13. Tests

Following `AGENTS.md`: the cheapest check that catches the regression. Unit tests for manifest canonicalisation, diff, gc marking and the session state machine. Integration tests with a fake Executor and a fake Workspace through the Session coordinator. Platform tests on real hosts, nightly.

| # | Scenario | Platforms | Pass condition |
| --- | --- | --- | --- |
| T1 | `local` start, stream, stdin, exit code | Linux, macOS, Windows | `printf` to stdout and stderr arrives on separate streams; stdin echoed back; exit code 7 reported as `exited 7` |
| T2 | `sandboxed` boundary | Linux (macOS after V3–V5) | write to `$HOME` of the real user fails; write to `/workspace` succeeds; outbound connection fails with `network: 'none'` and succeeds with `'host'`; host processes not listed (Linux) |
| T3 | Unavailable means fail | all | with bwrap hidden from `PATH`, `sandboxed` start fails with `executor_unavailable` naming bwrap; a `memoryBytes` request on macOS fails with `limit_unavailable`; Windows `sandboxed` probe reports unavailable; nothing ran |
| T4 | cwd validation | all | `../x`, an absolute path and a symlink pointing outside the root fail with `cwd_outside_workspace` |
| T5 | Timeout cleanup | all | a command that forks a grandchild and sleeps is killed at `wallTimeoutMs`; no process of the tree remains; `exit` is `timeout` |
| T6 | Cancel cleanup | all | same tree, `cancel()`; no process remains; second `cancel()` is a no-op; `exit` is `cancelled` |
| T7 | Limits | per §6.3 | each enforced limit triggers `exit: limit` (or the documented signal) with a minimal program; each unavailable one fails at start |
| T8 | Overlay mount, checkpoint, restore | Linux | write, delete and rename in the merged view; checkpoint; lower unchanged; restore of the previous checkpoint after unmount shows the old tree; whiteouts never appear in manifests |
| T9 | Snapshot fallback | macOS, Windows | checkpoint while idle is `frozen`/`quiescent`; a file modified between passes yields a retry then `workspace_unstable`; restore with a file open fails on Windows and leaves the head unchanged; symlink restore without Developer Mode fails with `symlink_privilege_required` |
| T10 | Pause during a command | Linux, macOS | a command printing one line per second is paused at line 3: no lines arrive while paused; checkpoint recorded `frozen`; resume yields lines 4–10, none missing or duplicated. Windows: pause fails with `suspend_unavailable` |
| T11 | Resume idempotency | all | two concurrent resumes of a parked session mount once; a resume of an active session is a no-op; a second pause creates no checkpoint |
| T12 | Crash between checkpoint and mount | all (fault injection) | kill the runtime after the commit and during view materialisation: after restart the partial view is gone, the next mount rebuilds and verifies it, the tree equals the checkpoint |
| T13 | Crash before commit | all (fault injection) | kill after the manifest rename, before the commit: head unchanged, orphan manifest not in history and removed by gc, writable layer in quarantine, session `parked` |
| T14 | Crash with commands running | all | kill the runtime: after restart no process of the session remains, commands recorded `lost`, the head checkpoint is mounted, the writable layer is in quarantine |
| T15 | Concurrent writers and messages | integration | two opens of one workspace: one succeeds, one `workspace_busy`; two commands in one session run concurrently; a start during a checkpoint gets `checkpoint_in_progress` |
| T16 | GC and in-use checkpoints | integration | a mounted workspace's base outside `keepPerWorkspace` survives gc; after unmount, its unique blobs go and shared blobs stay; gc during a checkpoint waits |
| T17 | Rewind and branch | unit + integration | rewind appends and keeps newer checkpoints reachable; branch adds no CAS bytes; diff lists exactly the edited paths; rewind on a mounted workspace fails with `workspace_mounted` |
| T18 | Restore intent recovery | Windows, macOS (forced two-step) | crash between the two renames: after restart `live/` is either the old or the new tree, never missing, never mixed |
| T19 | Encrypted profile | all | archive is not readable as tar; decrypts only with the right key and associated data; no plaintext outside the documented directory after close; a login written in session A is present in session B |
| T20 | Session deletion and profile | all | deleting a session removes its workspace and keeps the profile; profile deletion while held fails; afterwards no archive version or key remains |
| T21 | Secrets stay out | all | a known token in `env` does not appear in SQLite, logs, checkpoints or profile archives |
| T22 | Backup and restore | all | backup without key, restore with key: histories identical, sessions `parked`; without key: profiles fail with a clear error |

---

## 14. Open questions

1. **May agent tools run on the host at all?**
   `AGENTS.md` says "Never execute agent tools on the host" and ADR 0001 chooses E2B. The decision is whether to amend both.
   - Amend, allowing `local` and `sandboxed`: the product runs on any of the three platforms without a VM or cloud key. The invariant becomes "agent tools run on the host only through an Executor whose boundary the user has been shown"; the threat model of §8 becomes product policy and `local` needs explicit user consent.
   - Amend for `sandboxed` only: no `local` executor in the product; Windows is unsupported, macOS depends on question 2, and Linux needs bwrap and user namespaces.
   - Do not amend: this design is not adopted; the runtime stays E2B-based and needs KVM or an E2B key.

2. **Does macOS get `sandboxed` through `sandbox-exec`?**
   The tool is marked deprecated [R15] and its profile language is undocumented.
   - Yes, after V3–V5 pass: macOS gets a filesystem and network boundary now; each macOS release must re-run the verifications, and Apple may remove or change the tool without a documented replacement for command-line use.
   - No: macOS supports `local` only in v0; any command that needs a boundary on macOS must wait for a future executor (a VM or remote one).

3. **How does the user see a Linux workspace?**
   The unprivileged overlay is visible only inside the runtime's namespace [L2]; the user's editor cannot open the files at their path.
   - Accept it: files are reachable only through the product (and an "open in terminal" that joins the namespace); rewind keeps the overlay's guarantees.
   - Use the `snapshot` backend on Linux too: a normal folder the user can edit, at the cost of the weaker rewind guarantees of §7.2 on every platform.
   - Mount the overlay in the host namespace through a privileged helper (root or `CAP_SYS_ADMIN`): visible to the user and keeps the guarantees, but installs a privileged component and needs packaging per distribution.

---

## 15. Evidence

### 15.1 References

| Id | Source | Used for |
| --- | --- | --- |
| R1 | Linux kernel, "Overlay Filesystem", https://docs.kernel.org/filesystems/overlayfs.html | upper/lower, whiteouts, changes to underlying filesystems, sharing layers, durability and copy up, `userxattr` |
| R2 | Linux kernel, "Control Group v2", https://docs.kernel.org/admin-guide/cgroup-v2.html | `cgroup.freeze`, `cgroup.kill`, `memory.max`, `pids.max`, delegation |
| R3 | `user_namespaces(7)`, https://man7.org/linux/man-pages/man7/user_namespaces.7.html | overlayfs mountable in a user namespace since Linux 5.11 |
| R4 | `unshare(1)`, https://man7.org/linux/man-pages/man1/unshare.1.html | namespace creation used in checks |
| R5 | `setrlimit(2)` (Linux), https://man7.org/linux/man-pages/man2/setrlimit.2.html | `RLIMIT_AS`, `RLIMIT_CPU`, `RLIMIT_FSIZE`, `RLIMIT_NPROC` per real user, inheritance across `fork`/`execve` |
| R6 | `fsync(2)` (Linux), https://man7.org/linux/man-pages/man2/fsync.2.html | directory fsync needed for the entry |
| R7 | `rename(2)` (Linux), https://man7.org/linux/man-pages/man2/rename.2.html | atomic replace |
| R8 | `bwrap(1)`, bubblewrap 0.12.0 (Debian 13), https://manpages.debian.org/trixie/bubblewrap/bwrap.1.en.html | every bwrap option used, overlay options, `--die-with-parent`, `--new-session` |
| R9 | `proc_pid_environ(5)`, https://man7.org/linux/man-pages/man5/proc_pid_environ.5.html | environment readable under a ptrace access check |
| R10 | `flock(2)`, https://man7.org/linux/man-pages/man2/flock.2.html | single-instance lock |
| R11 | `PR_SET_PDEATHSIG(2const)`, https://man7.org/linux/man-pages/man2/PR_SET_PDEATHSIG.2const.html | parent-death signal |
| R12 | `setpriv(1)`, https://man7.org/linux/man-pages/man1/setpriv.1.html | `--pdeathsig`, `--inh-caps`, `--bounding-set` |
| R13 | `nsenter(1)`, https://man7.org/linux/man-pages/man1/nsenter.1.html | `--preserve-credentials` |
| R14 | Apple, `clonefile(2)`, XNU source, https://github.com/apple-oss-distributions/xnu/blob/main/bsd/man/man2/clonefile.2 | copy-on-write clones, directories discouraged, `ENOTSUP`, `EXDEV` |
| R15 | Apple, `sandbox-exec(1)` manual page (Xcode man pages mirror), https://keith.github.io/xcode-man-pages/sandbox-exec.1.html | DEPRECATED notice; verify with `man sandbox-exec` on the target Mac |
| R16 | Apple, `getrlimit(2)`, XNU source, https://github.com/apple-oss-distributions/xnu/blob/main/bsd/man/man2/getrlimit.2 | macOS resources: `RLIMIT_CPU`, `RLIMIT_FSIZE`, `RLIMIT_NPROC` per user id, advisory `RLIMIT_RSS`, no `RLIMIT_AS` |
| R17 | Apple, `kill(2)`, XNU source, https://github.com/apple-oss-distributions/xnu/blob/main/bsd/man/man2/kill.2 | signalling a process group |
| R18 | Ubuntu, "Restricted unprivileged user namespaces are coming to Ubuntu 23.10", https://ubuntu.com/blog/ubuntu-23-10-restricted-unprivileged-user-namespaces | AppArmor `userns` rule requirement |
| R19 | Launchpad bug 2046477, "Enable unprivileged user namespace restrictions by default", https://bugs.launchpad.net/bugs/2046477 | default from Ubuntu 24.04 |
| R20 | `systemd.resource-control(5)`, https://www.freedesktop.org/software/systemd/man/latest/systemd.resource-control.html | `MemoryMax=`, `Delegate=` |
| R21 | `kill(2)` (Linux), https://man7.org/linux/man-pages/man2/kill.2.html | negative pid signals a process group |
| R22 | Microsoft, "Job Objects", https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects | association, child processes, breakaway, `TerminateJobObject` |
| R23 | Microsoft, `JOBOBJECT_EXTENDED_LIMIT_INFORMATION`, https://learn.microsoft.com/en-us/windows/win32/api/winnt/ns-winnt-jobobject_extended_limit_information | `JobMemoryLimit`, `ProcessMemoryLimit` |
| R24 | Microsoft, `JOBOBJECT_BASIC_LIMIT_INFORMATION`, https://learn.microsoft.com/en-us/windows/win32/api/winnt/ns-winnt-jobobject_basic_limit_information | `KILL_ON_JOB_CLOSE`, `PROCESS_TIME`, `ACTIVE_PROCESS` |
| R26 | Microsoft, `JOBOBJECT_CPU_RATE_CONTROL_INFORMATION`, https://learn.microsoft.com/en-us/windows/win32/api/winnt/ns-winnt-jobobject_cpu_rate_control_information | CPU rate control (deferred) |
| R27 | Microsoft, `LockFileEx`, https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-lockfileex | single-instance lock |
| R28 | Microsoft, "Block cloning on ReFS", https://learn.microsoft.com/en-us/windows-server/storage/refs/block-cloning | same-volume requirement; native in Windows 11 24H2 copy operations |
| R29 | Microsoft, "Set up a Dev Drive on Windows 11", https://learn.microsoft.com/en-us/windows/dev-drive/ | Dev Drive is ReFS; block cloning from 24H2 |
| R30 | Apple, `rename(2)` / `renamex_np`, XNU source, https://github.com/apple-oss-distributions/xnu/blob/main/bsd/man/man2/rename.2 | `RENAME_SWAP` atomic swap where supported |
| R31 | Microsoft, `MoveFileExW`, https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-movefileexw | cannot replace an existing directory; `MOVEFILE_WRITE_THROUGH` |
| R32 | Microsoft, `CreateSymbolicLinkW`, https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-createsymboliclinkw | unprivileged creation needs Developer Mode |
| R33 | Apple, `fsync(2)`, XNU source, https://github.com/apple-oss-distributions/xnu/blob/main/bsd/man/man2/fsync.2 | `F_FULLFSYNC` |
| R34 | Microsoft, `FlushFileBuffers`, https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-flushfilebuffers | durable writes on Windows |
| R35 | LayerFS 1.1.0, `README.md`, https://github.com/Ephemeral-AI-Lab/layerfs | model, status note, durability warning, FUSE, prior-art limits |
| R36 | LayerFS, `docs/general/concepts.md`, https://github.com/Ephemeral-AI-Lab/layerfs/blob/main/docs/general/concepts.md | durable, workspace, content and projection models |

### 15.2 Local checks

Reference host: Debian 13, Linux 6.12, x86_64, util-linux 2.41.5, unprivileged user, no root. Each check runs in a fresh temporary directory.

| Id | Check | Result |
| --- | --- | --- |
| L1 | `command -v bwrap unshare setpriv prlimit`; `cat /proc/sys/kernel/unprivileged_userns_clone`; `stat -fc %T /sys/fs/cgroup`; `grep -w overlay /proc/filesystems` | `bwrap` absent; `unshare`, `setpriv`, `prlimit` present; userns clone `1`; cgroup2; overlay listed |
| L2 | `mkdir lower upper work merged; echo base > lower/a; unshare --user --map-root-user --mount sh -c 'mount -t overlay overlay -o lowerdir=lower,upperdir=upper,workdir=work,userxattr merged; exec sleep 30' &` then `nsenter --preserve-credentials --user --mount --target <pid> sh -c 'id -u; cat merged/a; echo x > merged/j; test -d "$HOME" && echo home_visible'`; outside: `ls merged; ls upper` | mount succeeds; joined process is uid `0`, reads `base`, writes `j`, sees `$HOME`; outside, `merged/` is empty and `upper/` holds `j` owned by the real user. In a second run, `rm merged/b` produced a `c---------  0, 0` whiteout in `upper/`. Without `--preserve-credentials`, `nsenter` fails with `setgroups failed: Operation not permitted`. |
| L3 | `unshare --user --map-root-user --net sh -c 'cat /proc/net/dev'`; `unshare --user --map-root-user --pid --fork --mount-proc sh -c 'echo $$'` | only `lo` in the new network namespace; shell is pid `1` |
| L4 | `setpriv --help \| grep pdeath`; `prlimit --as=200000000 --cpu=1 -- sh -c 'ulimit -v; ulimit -t'` | `--pdeathsig` supported; limits applied (`195312` KiB, `1` s) |
| L5 | `systemd-run --user --scope -p MemoryMax=64M true` | failed: no user bus in the check shell. Delegated cgroups were not verified on this host. |

### 15.3 Verifications required before implementation

| Id | What must be shown | Blocks |
| --- | --- | --- |
| V1 | On a Linux host with bwrap: bwrap started after joining an L2-style holder's user and mount namespaces can `--bind` the merged directory to `/workspace`, and T2 passes inside it | `sandboxed` on Linux with the overlay backend |
| V2 | `local` on Linux after the capability drop of §6.1: `capsh --print` (or `/proc/self/status` `CapEff`) shows no capabilities inside the joined namespace | §6.1 as written |
| V3 | On each supported macOS: a `sandbox-exec` profile denies writes outside the workspace and private tmp, verified by attempted writes to `$HOME` | macOS `sandboxed` |
| V4 | Same profile denies outbound TCP and UDP, including to loopback, unless `network: 'host'` | macOS `sandboxed` |
| V5 | Same profile denies reads of `$HOME` outside the profile directory, and child processes inherit the profile | macOS `sandboxed` |
| V6 | Linux in a systemd user session: a delegated scope with `MemoryMax=` and `pids.max` stops a test program, and `cgroup.freeze` suspends and resumes it | `memoryBytes`, `maxProcesses`, cgroup suspend on Linux |
