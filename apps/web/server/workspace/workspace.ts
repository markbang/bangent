import {
  accessSync,
  chmodSync,
  constants,
  copyFileSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, posix, relative, resolve, sep } from 'node:path'
import { describe, errnoOf, WorkspaceError } from './errors'
import { ensureParent, fileId, lexists, removeTreeExceptGit } from './fs-util'
import type { GitignoreFile } from './gitignore'
import { acquireRuntimeLock, exchangeSupported, makeWhiteout, type RuntimeLock } from './native'
import { type CompiledPolicy, compilePolicy, readPolicy } from './policy'
import { carryParents, findCarryConflict, finishCommitted, resolveIntent, runSwitch, siblingPaths } from './rewind'
import { PackReader, referencedPacks, removeUnreferencedPacks } from './pack'
import { discardSnapshot, fsyncPath, type ManifestEntry, materialise, materialiseFile, partitionEntries, readManifest, readSnapshotFile, UnstableError, verifySnapshot, writeSnapshot } from './snapshot'
import { type RewindIntent, WorkspaceStore } from './store'
import type {
  Binding,
  CheckpointReason,
  GcPolicy,
  GcReport,
  HistoryEntry,
  SessionId,
  Tier,
  VerifyReport,
  Workspace,
  WorkspaceId,
  WorkspaceProbe,
} from './types'
import { isExcluded, type WalkResult, walkProject, withGitignore } from './walk'

export type HookPoint =
  | 'checkpoint:file'
  | 'checkpoint:before-rename'
  | 'checkpoint:before-commit'
  | 'rewind:materialising'
  | 'rewind:staged'
  | 'rewind:carrying'
  | 'rewind:carried'
  | 'rewind:moved-old'
  | 'rewind:switched'
  | 'rewind:moved-back'
  | 'rewind:before-commit'
  | 'rewind:rolling-back'
  | 'restore:pinned'
  | 'verify:pinned'

export type HookDetail = { workspace: WorkspaceId; seq: number; index?: number }

export type WorkspaceOptions = {
  /** Private runtime directory: `runtime.lock`, `workspace.sqlite` and `store/`. */
  dataDir: string
  /** Called at named points of each operation; tests use it to kill the process or inject a failure. */
  onPoint?: (point: HookPoint, detail: HookDetail) => Promise<void> | void
  /** `two-step` disables the atomic exchange, as on Windows. */
  switchMode?: 'auto' | 'two-step'
}

export type StartupReport = {
  removedTemp: string[]
  removedOrphans: string[]
  intents: { workspace: WorkspaceId; outcome: 'rolled-back' | 'rolled-forward' | 'failed'; error?: string }[]
}

const idPattern = /^[a-z0-9-]{1,63}$/
const stabilityAttempts = 3

class LocalBinding implements Binding {
  #running = false
  released = false

  constructor(
    readonly workspace: WorkspaceId,
    readonly root: string,
    readonly holder: SessionId,
    readonly tier: Tier,
    readonly owner: LocalWorkspace,
    readonly onRelease: (b: LocalBinding) => Promise<void>,
  ) {}

  get commandsRunning(): boolean {
    return this.#running
  }

  setCommandsRunning(running: boolean): void {
    this.#running = running
  }

  release(): Promise<void> {
    return this.onRelease(this)
  }
}

/** Opens the data directory, takes the runtime lock and cleans up abandoned state before returning. */
export async function openWorkspace(options: WorkspaceOptions): Promise<LocalWorkspace> {
  const dataDir = resolve(options.dataDir)
  mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  const lock = await acquireRuntimeLock(join(dataDir, 'runtime.lock'))
  try {
    const store = new WorkspaceStore(join(dataDir, 'workspace.sqlite'))
    const storeDir = join(dataDir, 'store')
    mkdirSync(storeDir, { recursive: true, mode: 0o700 })
    const capabilities = probeStore(storeDir)
    const exchange = options.switchMode !== 'two-step' && (await exchangeSupported())
    const workspace = new LocalWorkspace(realpathSync(dataDir), store, storeDir, lock, capabilities, exchange ? 'exchange' : 'two-step', options.onPoint)
    await workspace.recover()
    return workspace
  } catch (error) {
    lock.release()
    throw error
  }
}

function probeStore(storeDir: string): { reflink: boolean; hardlink: boolean } {
  const dir = join(storeDir, `.probe-${process.pid}`)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { mode: 0o700 })
  try {
    writeFileSync(join(dir, 'a'), 'probe')
    let reflink = true
    try {
      copyFileSync(join(dir, 'a'), join(dir, 'r'), constants.COPYFILE_FICLONE_FORCE)
    } catch {
      reflink = false
    }
    let hardlink = true
    try {
      linkSync(join(dir, 'a'), join(dir, 'h'))
    } catch {
      hardlink = false
    }
    return { reflink, hardlink }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export class LocalWorkspace implements Workspace {
  readonly #queues = new Map<WorkspaceId, Promise<unknown>>()
  readonly #pins = new Map<string, number>()
  readonly #bindings = new Set<LocalBinding>()
  #closed = false
  startup: StartupReport = { removedTemp: [], removedOrphans: [], intents: [] }

  constructor(
    readonly dataDir: string,
    readonly store: WorkspaceStore,
    readonly storeDir: string,
    readonly lock: RuntimeLock,
    readonly capabilities: { reflink: boolean; hardlink: boolean },
    readonly switchMode: 'exchange' | 'two-step',
    readonly onPoint?: WorkspaceOptions['onPoint'],
  ) {}

  close(): void {
    if (this.#closed) return
    this.#closed = true
    this.store.close()
    this.lock.release()
  }

  /** §9.2: resolve every rewind intent, then delete unfinished snapshots and orphans. */
  async recover(): Promise<void> {
    for (const intent of this.store.intents()) {
      try {
        const outcome = await resolveIntent(this.#switchContext(intent), intent)
        this.startup.intents.push({ workspace: intent.workspace, outcome })
      } catch (error) {
        this.startup.intents.push({ workspace: intent.workspace, outcome: 'failed', error: describe(error) })
        console.error(`workspace ${intent.workspace}: rewind recovery failed: ${describe(error)}`)
      }
    }
    const pending = new Set(this.store.intents().map((intent) => intent.before.dir))
    const known = new Set(this.store.workspaces())
    for (const name of readdirSync(this.storeDir)) {
      const wsDir = join(this.storeDir, name)
      if (!known.has(name)) {
        rmSync(wsDir, { recursive: true, force: true })
        this.startup.removedOrphans.push(wsDir)
        continue
      }
      const live = new Set(this.store.snapshotSeqs(name).map(String))
      for (const entry of readdirSync(wsDir)) {
        const path = join(wsDir, entry)
        if (entry === 'packs' || live.has(entry) || pending.has(path)) continue
        rmSync(path, { recursive: true, force: true })
        ;(entry.endsWith('.tmp') ? this.startup.removedTemp : this.startup.removedOrphans).push(path)
      }
      this.startup.removedOrphans.push(...this.#sweepPacks(name, [...pending].filter((dir) => dirname(dir) === wsDir)))
    }
  }

  /**
   * Deletes the packs of a workspace that no snapshot can read: not referenced by a committed snapshot, a
   * snapshot in use (pinned) or a pending `before-rewind` snapshot, and not being written. If a committed
   * manifest cannot be read, nothing is deleted.
   */
  #sweepPacks(workspace: WorkspaceId, pendingDirs: string[]): string[] {
    const wsDir = join(this.storeDir, workspace)
    const pinned = new Set<number>()
    const prefix = `${workspace}/`
    for (const key of this.#pins.keys()) if (key.startsWith(prefix)) pinned.add(Number(key.slice(prefix.length)))
    const referenced = new Set<number>()
    const required = [...this.store.snapshotSeqs(workspace).map((seq) => join(wsDir, String(seq))), ...pendingDirs]
    for (const dir of required) {
      try {
        referencedPacks(readManifest(dir).entries, referenced)
      } catch (error) {
        console.error(`workspace ${workspace}: kept every pack because ${dir} has no readable manifest: ${describe(error)}`)
        return []
      }
    }
    for (const seq of pinned) {
      const dir = join(wsDir, String(seq))
      if (existsSync(join(dir, 'manifest.json'))) referencedPacks(readManifest(dir).entries, referenced)
    }
    return removeUnreferencedPacks(wsDir, referenced, pinned)
  }

  async probe(projectRoot: string): Promise<WorkspaceProbe> {
    const root = canonicalRoot(projectRoot)
    return {
      tier: this.#tierFor(root),
      sameFilesystem: sameFilesystem(root, this.storeDir),
      atomicSwitch: this.switchMode,
      parentWritable: parentWritable(root),
    }
  }

  async bind(id: WorkspaceId, projectRoot: string, holder: SessionId, owner?: string): Promise<Binding> {
    this.#open()
    if (!idPattern.test(id)) throw new WorkspaceError('invalid_workspace_id', `"${id}" must match [a-z0-9-]{1,63}`)
    const root = canonicalRoot(projectRoot)
    if (within(root, this.dataDir)) throw new WorkspaceError('root_inside_data', `${root} is inside the runtime data directory ${this.dataDir}`)
    if (within(this.dataDir, root)) {
      throw new WorkspaceError('root_contains_data', `the runtime data directory ${this.dataDir} is inside ${root}; move the data directory out of the project`)
    }
    const result = this.store.bind(id, root, holder, owner)
    if (!result.ok) {
      if (result.owner !== undefined) throw new WorkspaceError('owner_mismatch', `workspace ${id} belongs to another account`)
      if (result.root !== undefined) throw new WorkspaceError('root_changed', `workspace ${id} is bound to ${result.root}, not ${root}`)
      throw new WorkspaceError('workspace_busy', `workspace ${id} is held by session ${result.holder}`)
    }
    const binding = new LocalBinding(id, root, holder, this.#tierFor(root), this, (b) => this.#release(b))
    this.#bindings.add(binding)
    return binding
  }

  /** Records `owner` on a workspace that has none; throws `owner_mismatch` if another account owns it. */
  claim(id: WorkspaceId, owner: string): void {
    this.#open()
    if (!this.store.claim(id, owner)) throw new WorkspaceError('owner_mismatch', `workspace ${id} belongs to another account`)
  }

  checkpoint(b: Binding, reason: CheckpointReason): Promise<HistoryEntry> {
    const binding = this.#binding(b)
    return this.#serialize(binding.workspace, async () => {
      this.#ready(binding)
      const compiled = readPolicy(binding.root)
      return (await this.#checkpoint(binding, reason, compiled)).entry
    })
  }

  restore(b: Binding, seq: number, paths: string[]): Promise<HistoryEntry> {
    const binding = this.#binding(b)
    return this.#serialize(binding.workspace, async () => {
      this.#ready(binding)
      const started = performance.now()
      const compiled = readPolicy(binding.root)
      const snapshotDir = this.#snapshotDir(binding.workspace, seq)
      const release = this.#pin(binding.workspace, seq)
      try {
        await this.#point('restore:pinned', { workspace: binding.workspace, seq })
        const targets = paths.map((path) => this.#restorePath(binding.root, compiled, path))
        this.#assertIntact(seq, snapshotDir)
        const manifest = readManifest(snapshotDir)
        const byPath = new Map(manifest.entries.map((e) => [e.path, e]))
        const newSeq = this.store.nextSeq(binding.workspace)
        const plan = targets.map((path) => {
          const entry = byPath.get(path)
          const live = lstatOrUndefined(join(binding.root, path))
          if (entry?.type === 'dir' || (!entry && live?.isDirectory())) {
            throw new WorkspaceError('path_not_restorable', `${path} is a directory; restore takes files and symlinks`)
          }
          if (entry && live?.isDirectory()) throw new WorkspaceError('path_not_restorable', `${path} is a directory in the project but a file in checkpoint ${seq}`)
          return { path, entry }
        })
        let files = 0
        let bytesCopied = 0
        for (const { path, entry } of plan) {
          const target = join(binding.root, path)
          try {
            if (!entry) {
              if (lexists(target)) unlinkSync(target)
              continue
            }
            ensureParent(target)
            const temp = join(dirname(target), `.${target.slice(dirname(target).length + 1)}.restore-${newSeq}`)
            rmSync(temp, { force: true })
            if (entry.type === 'symlink') {
              symlinkSync(entry.target!, temp)
            } else if (entry.type === 'whiteout') {
              makeWhiteout(temp)
            } else {
              bytesCopied += materialiseFile(snapshotDir, entry, temp, materialiseTier(binding.tier))
            }
            files++
            renameSync(temp, target)
          } catch (error) {
            throw new WorkspaceError('restore_failed', `${path}: ${describe(error)}`, { cause: error })
          }
        }
        const entry: HistoryEntry = {
          workspace: binding.workspace,
          seq: newSeq,
          kind: 'restore',
          from: seq,
          tier: materialiseTier(binding.tier),
          files,
          bytesCopied,
          durationMs: elapsed(started),
          skipped: [],
          policy: compiled.policy,
          pruned: 0,
          createdAt: new Date().toISOString(),
        }
        this.store.append(entry, false)
        return entry
      } finally {
        release()
      }
    })
  }

  rewind(b: Binding, seq: number): Promise<HistoryEntry> {
    const binding = this.#binding(b)
    return this.#serialize(binding.workspace, async () => {
      this.#ready(binding)
      const root = binding.root
      if (!parentWritable(root)) throw new WorkspaceError('parent_not_writable', `rewind needs write access to ${dirname(root)}`)
      const compiled = readPolicy(root)
      const snapshotDir = this.#snapshotDir(binding.workspace, seq)
      const release = this.#pin(binding.workspace, seq)
      let unpinBefore = () => {}
      try {
        this.#assertIntact(seq, snapshotDir)
        const before = await this.#checkpoint(binding, 'before-rewind', compiled, { deferCommit: true })
        unpinBefore = before.unpin
        const beforeDir = join(this.storeDir, binding.workspace, String(before.entry.seq))
        const dropBefore = () => discardSnapshot(beforeDir)
        const started = Date.now()
        const rewindSeq = before.entry.seq + 1
        const { staging, old, carry } = siblingPaths(root, rewindSeq)
        for (const path of [staging, old, carry]) {
          if (lexists(path)) {
            dropBefore()
            throw new WorkspaceError('switch_failed', `${path} already exists; remove it or let the next start clean it up`)
          }
        }
        const manifest = readManifest(snapshotDir)
        const notInTarget = partitionEntries(before.walk.entries, compilePolicy(manifest.policy), (path) => readFileSync(join(root, path), 'utf8')).topmost
        const carryList = [...new Set([...before.walk.carry, ...notInTarget])].sort()
        const targetEntries = new Map(manifest.entries.map((e) => [e.path, e]))
        const packs = new PackReader(join(this.storeDir, binding.workspace))
        let selected
        try {
          selected = partitionEntries(manifest.entries, compiled, (path) => readSnapshotFile(snapshotDir, targetEntries.get(path)!, packs).toString('utf8'), new Set(carryList))
        } finally {
          packs.close()
        }
        const keep = selected.keep
        const notMaterialised = selected.dropped
        const tier = materialiseTier(binding.tier)
        mkdirSync(staging, { mode: 0o700 })
        const intent: RewindIntent = {
          workspace: binding.workspace,
          seq: rewindSeq,
          root,
          staging,
          old,
          carry,
          carryList,
          stagingId: fileId(staging)!,
          dirTimes: dirTimesFor(carryList, before.walk, manifest.root.mtimeNs, keep),
          phase: 'staged',
          before: { entry: before.entry, dir: beforeDir },
          startedAt: started,
          entry: {
            workspace: binding.workspace,
            seq: rewindSeq,
            kind: 'rewind',
            from: seq,
            tier,
            files: 0,
            bytesCopied: 0,
            skipped: before.walk.skipped,
            policy: compiled.policy,
            pruned: before.walk.pruned,
            notMaterialised,
          },
        }
        this.store.saveIntent(intent)
        const abandon = (error: WorkspaceError) => {
          removeTreeExceptGit(staging)
          dropBefore()
          this.store.dropIntent(binding.workspace)
          return error
        }
        try {
          await this.#point('rewind:materialising', { workspace: binding.workspace, seq: rewindSeq })
          const copied = materialise(keep, snapshotDir, staging, tier)
          chmodSync(staging, manifest.root.mode & 0o7777)
          intent.entry.files = copied.files
          intent.entry.bytesCopied = copied.bytesCopied
        } catch (error) {
          throw abandon(new WorkspaceError('checkpoint_failed', `could not materialise checkpoint ${seq} into ${staging}: ${describe(error)}; the project is unchanged`, { cause: error }))
        }
        const conflict = findCarryConflict(staging, carryList)
        if (conflict) {
          throw abandon(new WorkspaceError('carry_conflict', `checkpoint ${seq} has a file where the carried path ${conflict} needs a directory; the project is unchanged`))
        }
        return await runSwitch(this.#switchContext(intent), intent)
      } finally {
        unpinBefore()
        release()
      }
    })
  }

  async history(id: WorkspaceId): Promise<HistoryEntry[]> {
    this.#open()
    return this.store.history(id)
  }

  async verify(id: WorkspaceId, seq: number): Promise<VerifyReport> {
    this.#open()
    const snapshotDir = this.#snapshotDir(id, seq)
    const release = this.#pin(id, seq)
    try {
      await this.#point('verify:pinned', { workspace: id, seq })
      const { mismatched, missing } = verifySnapshot(snapshotDir)
      return { seq, ok: mismatched.length === 0 && missing.length === 0, mismatched, missing }
    } finally {
      release()
    }
  }

  async gc(policy: GcPolicy): Promise<GcReport> {
    this.#open()
    const keep = policy.keepPerWorkspace
    if (!Number.isInteger(keep) || keep < 0) throw new RangeError(`keepPerWorkspace must be a non-negative integer, got ${keep}`)
    const report: GcReport = { deleted: [], kept: 0, inUse: [], orphansRemoved: 0 }
    for (const workspace of this.store.workspaces()) {
      const seqs = this.store.snapshotSeqs(workspace)
      report.kept += Math.min(keep, seqs.length)
      for (const seq of seqs.slice(keep)) {
        if (this.#pinned(workspace, seq)) {
          report.inUse.push({ workspace, seq })
          report.kept++
          continue
        }
        this.store.markSnapshotDeleted(workspace, seq)
        rmSync(join(this.storeDir, workspace, String(seq)), { recursive: true, force: true })
        report.deleted.push({ workspace, seq })
      }
      const wsDir = join(this.storeDir, workspace)
      if (!existsSync(wsDir)) continue
      const live = new Set(this.store.snapshotSeqs(workspace).map(String))
      for (const entry of readdirSync(wsDir)) {
        const seq = Number.parseInt(entry, 10)
        if (entry === 'packs' || live.has(entry) || this.#pinned(workspace, seq)) continue
        rmSync(join(wsDir, entry), { recursive: true, force: true })
        report.orphansRemoved++
      }
      report.orphansRemoved += this.#sweepPacks(workspace, []).length
    }
    return report
  }

  forget(id: WorkspaceId): Promise<void> {
    this.#open()
    return this.#serialize(id, async () => {
      const holder = this.store.holder(id)
      if (holder !== undefined) throw new WorkspaceError('workspace_bound', `workspace ${id} is bound by session ${holder}; release it first`)
      this.store.forget(id)
      rmSync(join(this.storeDir, id), { recursive: true, force: true })
    })
  }

  /**
   * With `deferCommit`, the snapshot is written but no history row is appended, and the snapshot stays pinned
   * until the caller calls `unpin`; rewind commits the row together with its own.
   */
  async #checkpoint(
    binding: LocalBinding,
    reason: CheckpointReason,
    compiled: CompiledPolicy,
    { deferCommit = false }: { deferCommit?: boolean } = {},
  ): Promise<{ entry: HistoryEntry; walk: WalkResult; unpin: () => void }> {
    const id = binding.workspace
    const wsDir = join(this.storeDir, id)
    if (!existsSync(wsDir)) {
      mkdirSync(wsDir, { recursive: true, mode: 0o700 })
      fsyncPath(this.storeDir)
    }
    for (let attempt = 1; attempt <= stabilityAttempts; attempt++) {
      const started = performance.now()
      const seq = this.store.nextSeq(id)
      const tmpDir = join(wsDir, `${seq}.tmp`)
      const finalDir = join(wsDir, String(seq))
      let walk: WalkResult
      try {
        walk = walkProject(binding.root, compiled)
      } catch (error) {
        throw new WorkspaceError('checkpoint_failed', `could not walk ${binding.root}: ${describe(error)}`, { cause: error })
      }
      const previousSeq = this.store.latestSnapshot(id)
      const unpinNew = this.#pin(id, seq)
      let keepPinned = false
      const unpinPrevious = previousSeq === undefined ? () => {} : this.#pin(id, previousSeq)
      try {
        let previous: { dir: string; manifest: Map<string, ManifestEntry> } | undefined
        if (previousSeq !== undefined) {
          const dir = join(wsDir, String(previousSeq))
          try {
            previous = { dir, manifest: new Map(readManifest(dir).entries.map((e) => [e.path, e])) }
          } catch {
            previous = undefined
          }
        }
        let output
        try {
          output = await writeSnapshot({
            workspace: id,
            seq,
            root: binding.root,
            tmpDir,
            finalDir,
            storeDir: wsDir,
            tier: binding.tier,
            policy: compiled.policy,
            walk,
            previous,
            onFile: this.onPoint ? (index) => this.#point('checkpoint:file', { workspace: id, seq, index }) : undefined,
            beforeRename: () => this.#point('checkpoint:before-rename', { workspace: id, seq }),
          })
        } catch (error) {
          rmSync(tmpDir, { recursive: true, force: true })
          if (error instanceof UnstableError) continue
          throw new WorkspaceError('checkpoint_failed', `checkpoint of ${binding.root} failed: ${describe(error)}`, { cause: error })
        }
        const entry: HistoryEntry = {
          workspace: id,
          seq,
          kind: 'checkpoint',
          reason,
          tier: binding.tier,
          files: output.files,
          bytesCopied: output.bytesCopied,
          durationMs: elapsed(started),
          skipped: walk.skipped,
          policy: compiled.policy,
          pruned: walk.pruned,
          createdAt: new Date().toISOString(),
        }
        try {
          await this.#point('checkpoint:before-commit', { workspace: id, seq })
          if (!deferCommit) this.store.append(entry, true)
        } catch (error) {
          discardSnapshot(finalDir)
          throw new WorkspaceError('checkpoint_failed', `could not commit checkpoint ${seq}: ${describe(error)}`, { cause: error })
        }
        keepPinned = deferCommit
        return { entry, walk, unpin: keepPinned ? unpinNew : () => {} }
      } finally {
        unpinPrevious()
        if (!keepPinned) unpinNew()
      }
    }
    throw new WorkspaceError('workspace_unstable', `${binding.root} kept changing during ${stabilityAttempts} checkpoint attempts`)
  }

  #restorePath(root: string, compiled: CompiledPolicy, raw: string): string {
    if (typeof raw !== 'string' || raw === '' || raw.startsWith('/') || /^[A-Za-z]:/.test(raw) || raw.includes('\\') || raw.includes('\0')) {
      throw new WorkspaceError('path_outside_project', `"${raw}" must be a non-empty path relative to the project root`)
    }
    const path = posix.normalize(raw).replace(/\/+$/, '')
    if (path === '.' || path === '..' || path.startsWith('../')) throw new WorkspaceError('path_outside_project', `"${raw}" leaves the project root`)
    const parts = path.split('/')
    let gitignores: readonly GitignoreFile[] = []
    for (let i = 0; i < parts.length; i++) {
      const prefix = parts.slice(0, i + 1).join('/')
      const parentDir = parts.slice(0, i).join('/')
      const parentAbs = parentDir === '' ? root : join(root, parentDir)
      gitignores = withGitignore(compiled, gitignores, parentDir, () => readLiveGitignore(parentAbs))
      const live = lstatOrUndefined(join(root, prefix))
      const last = i === parts.length - 1
      if (!last && live && !live.isDirectory()) {
        throw new WorkspaceError('path_outside_project', `"${raw}": ${prefix} is not a directory in the project${live.isSymbolicLink() ? ' (a symlink)' : ''}`)
      }
      if (isExcluded(compiled, gitignores, prefix, parts[i]!, last ? (live?.isDirectory() ?? false) : true)) {
        throw new WorkspaceError('path_excluded', `"${raw}" is excluded by the current checkpoint policy${parts[i] === '.git' ? ' (.git is never restored)' : ''}`)
      }
    }
    return path
  }

  #snapshotDir(id: WorkspaceId, seq: number): string {
    const row = this.store.entry(id, seq)
    if (!row || row.entry.kind !== 'checkpoint') throw new WorkspaceError('checkpoint_not_found', `workspace ${id} has no checkpoint ${seq}`)
    if (!row.hasSnapshot) throw new WorkspaceError('checkpoint_not_found', `the snapshot of checkpoint ${seq} in workspace ${id} was removed by gc`)
    return join(this.storeDir, id, String(seq))
  }

  #assertIntact(seq: number, snapshotDir: string): void {
    const { mismatched, missing } = verifySnapshot(snapshotDir)
    if (mismatched.length > 0 || missing.length > 0) {
      const list = [...mismatched.map((p) => `changed ${p}`), ...missing.map((p) => `missing ${p}`)].slice(0, 10).join(', ')
      throw new WorkspaceError('checkpoint_corrupt', `checkpoint ${seq} does not match its manifest: ${list}; nothing was changed`)
    }
  }

  #switchContext(intent: RewindIntent) {
    return {
      store: this.store,
      switchMode: this.switchMode,
      hook: (phase: string, index?: number) =>
        this.#point(`rewind:${phase}` as HookPoint, { workspace: intent.workspace, seq: intent.seq, ...(index === undefined ? {} : { index }) }),
    }
  }

  async #point(point: HookPoint, detail: HookDetail): Promise<void> {
    if (this.onPoint) await this.onPoint(point, detail)
  }

  #tierFor(root: string): Tier {
    if (this.capabilities.reflink && sameFilesystem(root, this.storeDir)) return 'reflink'
    return this.capabilities.hardlink ? 'hardlink' : 'copy'
  }

  #pin(id: WorkspaceId, seq: number): () => void {
    const key = `${id}/${seq}`
    this.#pins.set(key, (this.#pins.get(key) ?? 0) + 1)
    let done = false
    return () => {
      if (done) return
      done = true
      const left = (this.#pins.get(key) ?? 1) - 1
      if (left === 0) this.#pins.delete(key)
      else this.#pins.set(key, left)
    }
  }

  #pinned(id: WorkspaceId, seq: number): boolean {
    return this.#pins.has(`${id}/${seq}`)
  }

  /** One operation at a time per workspace; a second caller waits for the first to finish. */
  #serialize<T>(id: WorkspaceId, task: () => Promise<T>): Promise<T> {
    const previous = this.#queues.get(id) ?? Promise.resolve()
    const run = previous.then(task, task)
    const settled = run.then(
      () => {},
      () => {},
    )
    this.#queues.set(id, settled)
    void settled.then(() => {
      if (this.#queues.get(id) === settled) this.#queues.delete(id)
    })
    return run
  }

  #binding(b: Binding): LocalBinding {
    this.#open()
    if (!(b instanceof LocalBinding) || b.owner !== this) throw new WorkspaceError('not_bound', 'this binding was not created by this workspace runtime')
    return b
  }

  #ready(binding: LocalBinding): void {
    if (binding.released || this.store.holder(binding.workspace) !== binding.holder) {
      throw new WorkspaceError('not_bound', `session ${binding.holder} no longer holds workspace ${binding.workspace}`)
    }
    if (binding.commandsRunning) throw new WorkspaceError('commands_running', `session ${binding.holder} has commands running in workspace ${binding.workspace}`)
    const intent = this.store.intent(binding.workspace)
    if (intent && !(intent.phase === 'committed' && finishCommitted({ store: this.store }, intent))) {
      throw new WorkspaceError('rewind_incomplete', `workspace ${binding.workspace} has an unfinished rewind that startup recovery could not resolve`)
    }
  }

  async #release(binding: LocalBinding): Promise<void> {
    if (binding.released) return
    await this.#serialize(binding.workspace, async () => {
      binding.released = true
      this.#bindings.delete(binding)
      const stillHeld = [...this.#bindings].some((b) => b.workspace === binding.workspace && b.holder === binding.holder)
      if (!stillHeld) this.store.release(binding.workspace, binding.holder)
    })
  }

  #open(): void {
    if (this.#closed) throw new Error('the workspace runtime is closed')
  }
}

function dirTimesFor(carryList: readonly string[], live: WalkResult, targetRootMtime: string, keep: readonly ManifestEntry[]): RewindIntent['dirTimes'] {
  const liveDirs = new Map(live.entries.map((e) => [e.path, e.mtimeNs]))
  const targetDirs = new Map(keep.filter((e) => e.type === 'dir').map((e) => [e.path, e.mtimeNs]))
  const times: RewindIntent['dirTimes'] = { old: {}, new: {} }
  for (const parent of carryParents(carryList)) {
    const oldTime = parent === '' ? live.root.mtimeNs : liveDirs.get(parent)
    const newTime = parent === '' ? targetRootMtime : targetDirs.get(parent)
    if (oldTime) times.old[parent] = oldTime
    if (newTime) times.new[parent] = newTime
  }
  return times
}

/** Restore and rewind never hardlink into the project. */
function materialiseTier(tier: Tier): Tier {
  return tier === 'reflink' ? 'reflink' : 'copy'
}

function canonicalRoot(projectRoot: string): string {
  let root: string
  try {
    root = realpathSync(resolve(projectRoot))
  } catch (error) {
    throw new WorkspaceError('not_a_directory', `${projectRoot} does not exist (${errnoOf(error) ?? describe(error)})`)
  }
  if (!statSync(root).isDirectory()) throw new WorkspaceError('not_a_directory', `${projectRoot} is not a directory`)
  if (dirname(root) === root) throw new WorkspaceError('not_a_directory', 'the filesystem root cannot be a workspace')
  return root
}

function within(path: string, dir: string): boolean {
  const rel = relative(dir, path)
  return rel === '' || (!rel.startsWith('..') && !rel.startsWith(sep) && !/^[A-Za-z]:/.test(rel))
}

function sameFilesystem(a: string, b: string): boolean {
  return statSync(a).dev === statSync(b).dev
}

function parentWritable(root: string): boolean {
  try {
    accessSync(dirname(root), constants.W_OK)
    return true
  } catch {
    return false
  }
}

function lstatOrUndefined(path: string) {
  try {
    return lstatSync(path)
  } catch {
    return undefined
  }
}

function readLiveGitignore(dir: string): string | undefined {
  const path = join(dir, '.gitignore')
  const stat = lstatOrUndefined(path)
  return stat?.isFile() ? readFileSync(path, 'utf8') : undefined
}

function elapsed(started: number): number {
  return Math.round((performance.now() - started) * 10) / 10
}
