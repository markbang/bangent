import { chmodSync, closeSync, constants, copyFileSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, type Stats, symlinkSync, writeSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { type FileTree, type RuntimeLayer, type Target, viewTree } from '../runtime'
import { exchangeNow, isOpaqueDir } from '../workspace/native'
import { type Base, mainNode, sha256Of, stateOf, unchangedSince } from './base'
import type { MainLock } from './lock'
import { isWhiteoutStat } from './view'

export type LayerErrorCode = 'layer_conflict' | 'layer_unknown_path' | 'layer_failed'

export class LayerError extends Error {
  constructor(
    readonly code: LayerErrorCode,
    message: string,
    readonly conflicts: Change[] = [],
  ) {
    super(message)
    this.name = 'LayerError'
  }
}

/**
 * One change of a chat against the main folder: a file, link or directory it added, one it changed (a directory that
 * replaces main's), or one it deleted. `conflict`: main changed it too since the chat first did.
 */
export type Change = { path: string; kind: 'added' | 'modified' | 'deleted'; dir: boolean; conflict: boolean }

type Bases = Record<string, Base>
/** An apply in progress at one path, kept beside the layer so a restart finishes it: `temp` holds the new version, then the old one. */
type Journal = { path: string; temp: string; phase: 'staged' | 'landed' }

const join2 = (dir: string, name: string) => (dir === '' ? name : `${dir}/${name}`)
const under = (path: string, root: string) => path === root || path.startsWith(`${root}/`)

function lstatOrNull(path: string): Stats | null {
  try {
    return lstatSync(path)
  } catch {
    return null
  }
}

function writeAtomically(path: string, text: string): void {
  const temp = `${path}.${crypto.randomUUID()}.tmp`
  const fd = openSync(temp, 'wx', 0o600)
  try {
    writeSync(fd, text)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  renameSync(temp, path)
}

/**
 * A chat's writable layer over the main folder (ADR 0010). `root` is what the chat's checkpoints keep: `upper/`, its changes in
 * overlayfs' upper-directory format, and `base.json`, main's version of each path it changed. `work` sits beside it.
 */
export class Layer implements RuntimeLayer {
  readonly root: string
  readonly upper: string
  readonly work: string
  readonly #bases: string
  readonly #journal: string

  constructor(
    readonly main: string,
    dir: string,
    readonly chatId: string,
    readonly lock: MainLock,
  ) {
    this.root = join(dir, chatId)
    this.upper = join(this.root, 'upper')
    this.work = join(dir, `${chatId}.work`)
    this.#bases = join(this.root, 'base.json')
    this.#journal = join(dir, `${chatId}.apply.json`)
  }

  /** Creates the directories on the chat's first run, and finishes an apply a stopped server left. */
  ensure(): void {
    if (!existsSync(this.upper)) {
      mkdirSync(this.upper, { recursive: true, mode: 0o700 })
      // The upper directory's own mode is the mode of the main folder in the chat's view.
      chmodSync(this.upper, lstatSync(this.main).mode & 0o7777)
    }
    mkdirSync(this.work, { recursive: true, mode: 0o700 })
    chmodSync(this.root, 0o700)
    this.#finishApply()
  }

  tree(readRoots: readonly string[]): FileTree {
    return viewTree({ lower: this.main, upper: this.upper }, readRoots, (target: Target) => this.#recordWrite(target.path))
  }

  mounted(): Promise<() => void> {
    return this.lock.shared()
  }

  /**
   * Records main's version of every path the command changed first, `unknown` where main changed during it, and forgets the
   * versions of paths the layer no longer changes.
   */
  afterCommand(startedAt: number): void {
    const bases = this.#load()
    const kept: Bases = {}
    const keepUnder = (root: string) => {
      for (const [path, base] of Object.entries(bases)) if (under(path, root)) kept[path] = base
    }
    const visit = (rel: string) => {
      for (const name of readdirSync(rel === '' ? this.upper : join(this.upper, rel)).sort()) {
        const path = join2(rel, name)
        const full = join(this.upper, path)
        const stat = lstatSync(full)
        if (stat.isDirectory() && !isOpaqueDir(full)) {
          visit(path)
          continue
        }
        if (stat.isDirectory() || isWhiteoutStat(stat)) keepUnder(path)
        kept[path] = bases[path] ?? stateOf(this.main, path, startedAt)
      }
    }
    if (existsSync(this.upper)) visit('')
    if (JSON.stringify(kept) !== JSON.stringify(bases)) this.#save(kept)
  }

  changes(): Change[] {
    const bases = this.#load()
    const out: Change[] = []
    const now = new Map<string, Base>()
    const stateNow = (path: string) => {
      let state = now.get(path)
      if (state === undefined) now.set(path, (state = stateOf(this.main, path)))
      return state
    }
    const changedHere = (path: string) => !unchangedSince(bases[path], stateNow(path))
    const changedUnder = (root: string) => Object.entries(bases).some(([path, base]) => path.startsWith(`${root}/`) && !unchangedSince(base, stateNow(path)))
    const visit = (rel: string) => {
      for (const name of readdirSync(rel === '' ? this.upper : join(this.upper, rel)).sort()) {
        const path = join2(rel, name)
        const full = join(this.upper, path)
        const stat = lstatSync(full)
        const main = mainNode(this.main, path)
        if (isWhiteoutStat(stat)) {
          if (main.kind !== 'absent') out.push({ path, kind: 'deleted', dir: main.kind === 'dir', conflict: changedHere(path) || changedUnder(path) })
        } else if (stat.isDirectory()) {
          if (isOpaqueDir(full)) out.push({ path, kind: main.kind === 'absent' ? 'added' : 'modified', dir: true, conflict: changedHere(path) || changedUnder(path) })
          else if (main.kind === 'dir') visit(path)
          else if (main.kind === 'absent') out.push({ path, kind: 'added', dir: true, conflict: changedUnder(path) })
          else out.push({ path, kind: 'modified', dir: true, conflict: true })
        } else if (main.kind === 'absent' || main.kind === 'dir' || !sameLeaf(full, stat, main.abs, main.stat)) {
          out.push({ path, kind: main.kind === 'absent' ? 'added' : 'modified', dir: false, conflict: changedHere(path) })
        }
      }
    }
    if (existsSync(this.upper)) visit('')
    return out
  }

  /**
   * Lands the chosen changes (default: every one) in the main folder, each atomically, and takes them out of the layer.
   * Refuses, changing nothing, if one conflicts and `overwrite` is not set. Holds the main folder alone while it runs.
   */
  async apply(paths?: readonly string[], { overwrite = false }: { overwrite?: boolean } = {}): Promise<Change[]> {
    const release = await this.lock.exclusive()
    try {
      this.#finishApply()
      const chosen = this.#choose(paths)
      const conflicts = chosen.filter((change) => change.conflict)
      if (conflicts.length > 0 && !overwrite) {
        throw new LayerError('layer_conflict', `main changed ${conflicts.map((c) => c.path).join(', ')} since this chat did; apply with overwrite to keep the chat's version, or discard to keep main's`, conflicts)
      }
      for (const change of chosen) this.#land(change)
      this.#tidy()
      return chosen
    } finally {
      release()
    }
  }

  /** Takes the chosen changes (default: every one, and all the layer holds) out of the layer; main is not touched. */
  discard(paths?: readonly string[]): Change[] {
    const chosen = this.#choose(paths)
    if (paths === undefined) {
      for (const name of existsSync(this.upper) ? readdirSync(this.upper) : []) rmSync(join(this.upper, name), { recursive: true, force: true })
      this.#save({})
      return chosen
    }
    const bases = this.#load()
    for (const { path } of chosen) {
      rmSync(join(this.upper, path), { recursive: true, force: true })
      for (const key of Object.keys(bases)) if (under(key, path)) delete bases[key]
    }
    this.#save(bases)
    this.#tidy()
    return chosen
  }

  #choose(paths: readonly string[] | undefined): Change[] {
    const changes = this.changes()
    if (paths === undefined) return changes
    const byPath = new Map(changes.map((change) => [change.path, change]))
    const unknown = paths.filter((path) => !byPath.has(path))
    if (unknown.length > 0) throw new LayerError('layer_unknown_path', `this chat has no change at ${unknown.join(', ')}`)
    return [...new Set(paths)].map((path) => byPath.get(path)!)
  }

  /** Before main changes: the parents exist in main, the new version waits beside the target, and the journal says so. */
  #land({ path }: Change): void {
    const source = join(this.upper, path)
    const target = join(this.main, path)
    this.#mainParents(path)
    const temp = join(dirname(target), `.bangent-apply-${crypto.randomUUID()}`)
    const stat = lstatSync(source)
    const deleting = isWhiteoutStat(stat)
    this.#write({ path, temp, phase: 'staged' })
    if (!deleting) copyEntry(source, temp, stat)
    const existing = lstatOrNull(target)
    if (deleting) {
      if (existing) renameSync(target, temp)
    } else if (!existing || (!existing.isDirectory() && !stat.isDirectory())) {
      renameSync(temp, target)
    } else if (!exchangeNow(temp, target)) {
      renameSync(target, `${temp}.old`)
      renameSync(temp, target)
      renameSync(`${temp}.old`, temp)
    }
    this.#write({ path, temp, phase: 'landed' })
    this.#finishApply()
  }

  /** The parents of `path` in main: a missing one is made with the chat's mode; one that is not a directory is a conflict apply did not foresee. */
  #mainParents(path: string): void {
    const parts = path.split('/').slice(0, -1)
    for (let i = 1; i <= parts.length; i++) {
      const rel = parts.slice(0, i).join('/')
      const node = mainNode(this.main, rel)
      if (node.kind === 'dir') continue
      if (node.kind !== 'absent') throw new LayerError('layer_failed', `main has a ${node.kind} at ${rel}, where ${path} needs a directory; nothing after it was applied`)
      mkdirSync(join(this.main, rel))
      const mode = lstatOrNull(join(this.upper, rel))?.mode
      if (mode !== undefined) chmodSync(join(this.main, rel), mode & 0o7777)
    }
  }

  /** Finishes what the journal names: a staged version is dropped, a landed one leaves the layer and main's old one is removed. */
  #finishApply(): void {
    let journal: Journal
    try {
      journal = JSON.parse(readFileSync(this.#journal, 'utf8')) as Journal
    } catch {
      return
    }
    const target = join(this.main, journal.path)
    // Stopped between the two renames of a switch without an exchange: main's version goes back.
    if (journal.phase === 'staged' && lstatOrNull(target) === null && lstatOrNull(`${journal.temp}.old`) !== null) renameSync(`${journal.temp}.old`, target)
    rmSync(journal.temp, { recursive: true, force: true })
    rmSync(`${journal.temp}.old`, { recursive: true, force: true })
    if (journal.phase === 'landed') {
      rmSync(join(this.upper, journal.path), { recursive: true, force: true })
      const bases = this.#load()
      for (const key of Object.keys(bases)) if (under(key, journal.path)) delete bases[key]
      this.#save(bases)
    }
    rmSync(this.#journal, { force: true })
  }

  /** Removes the layer's empty directories that only merge with main's, which change nothing. */
  #tidy(): void {
    const bases = this.#load()
    const prune = (rel: string): boolean => {
      const full = rel === '' ? this.upper : join(this.upper, rel)
      let empty = true
      for (const name of readdirSync(full)) {
        const path = join2(rel, name)
        const child = join(this.upper, path)
        const stat = lstatSync(child)
        if (stat.isDirectory() && !isOpaqueDir(child) && mainNode(this.main, path).kind === 'dir' && !(path in bases) && prune(path)) {
          rmSync(child, { recursive: true })
          continue
        }
        empty = false
      }
      return empty
    }
    if (existsSync(this.upper)) prune('')
  }

  #recordWrite(path: string): void {
    const bases = this.#load()
    if (path in bases) return
    bases[path] = stateOf(this.main, path)
    this.#save(bases)
  }

  #load(): Bases {
    try {
      return (JSON.parse(readFileSync(this.#bases, 'utf8')) as { bases: Bases }).bases
    } catch {
      return {}
    }
  }

  #save(bases: Bases): void {
    writeAtomically(this.#bases, `${JSON.stringify({ version: 1, bases })}\n`)
  }

  #write(journal: Journal): void {
    writeAtomically(this.#journal, JSON.stringify(journal))
  }
}

function sameLeaf(upper: string, a: Stats, main: string, b: Stats): boolean {
  if ((a.mode & 0o170000) !== (b.mode & 0o170000) || (a.mode & 0o7777) !== (b.mode & 0o7777)) return false
  if (a.isSymbolicLink()) return readlinkSync(upper) === readlinkSync(main)
  if (a.isFile()) return a.size === b.size && sha256Of(upper) === sha256Of(main)
  return a.rdev === b.rdev
}

/** A copy of an entry of the layer, as main will hold it: no overlay marks, whiteouts left out. */
function copyEntry(source: string, target: string, stat: Stats): void {
  if (stat.isSymbolicLink()) {
    symlinkSync(readlinkSync(source), target)
  } else if (stat.isFile()) {
    copyFileSync(source, target, constants.COPYFILE_FICLONE)
    chmodSync(target, stat.mode & 0o7777)
  } else if (stat.isDirectory()) {
    mkdirSync(target, { mode: 0o700 })
    for (const name of readdirSync(source)) {
      const child = lstatSync(join(source, name))
      if (isWhiteoutStat(child) || !(child.isFile() || child.isDirectory() || child.isSymbolicLink())) continue
      copyEntry(join(source, name), join(target, name), child)
    }
    chmodSync(target, stat.mode & 0o7777)
  } else {
    throw new LayerError('layer_failed', `${basename(source)} is a special file, which apply does not copy`)
  }
}
