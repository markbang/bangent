import {
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readlinkSync,
  readSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { errnoOf } from './errors'
import type { GitignoreFile } from './gitignore'
import { setTimesNs, syncFilesystem } from './native'
import type { CompiledPolicy } from './policy'
import type { ExclusionPolicy, Tier, WorkspaceId } from './types'
import { isExcluded, sameStamp, type StatStamp, stampOf, type WalkEntry, withGitignore } from './walk'

export type ManifestEntry = WalkEntry & { sha256?: string }

export type Manifest = {
  version: 1
  workspace: WorkspaceId
  seq: number
  root: StatStamp
  policy: ExclusionPolicy
  entries: ManifestEntry[]
}

const inlineLimit = 8 * 1024 * 1024
const chunkSize = 1024 * 1024

export const treeDir = (snapshotDir: string) => join(snapshotDir, 'tree')
export const manifestPath = (snapshotDir: string) => join(snapshotDir, 'manifest.json')

export function readManifest(snapshotDir: string): Manifest {
  return JSON.parse(readFileSync(manifestPath(snapshotDir), 'utf8')) as Manifest
}

export function hashFile(path: string, size: number): { sha256: string; bytes?: Buffer } {
  const hasher = new Bun.CryptoHasher('sha256')
  if (size <= inlineLimit) {
    const bytes = readFileSync(path)
    hasher.update(bytes)
    return { sha256: hasher.digest('hex'), bytes }
  }
  const fd = openSync(path, 'r')
  try {
    const buffer = Buffer.allocUnsafe(chunkSize)
    for (;;) {
      const read = readSync(fd, buffer, 0, chunkSize, null)
      if (read === 0) break
      hasher.update(buffer.subarray(0, read))
    }
  } finally {
    closeSync(fd)
  }
  return { sha256: hasher.digest('hex') }
}

export class UnstableError extends Error {
  constructor(readonly path: string) {
    super(`${path} changed while the checkpoint ran`)
  }
}

export type SnapshotInput = {
  workspace: WorkspaceId
  seq: number
  root: string
  tmpDir: string
  finalDir: string
  storeDir: string
  tier: Tier
  policy: ExclusionPolicy
  walk: { root: StatStamp; entries: WalkEntry[] }
  previous?: { dir: string; manifest: Map<string, ManifestEntry> }
  onFile?: (index: number) => Promise<void> | void
  beforeRename?: () => Promise<void> | void
}

export type SnapshotOutput = { files: number; bytesCopied: number }

/** Writes `<seq>.tmp`, checks stability, makes it durable and renames it to `<seq>`. No history row is written here. */
export async function writeSnapshot(input: SnapshotInput): Promise<SnapshotOutput> {
  const { root, tmpDir, tier } = input
  rmSync(tmpDir, { recursive: true, force: true })
  const tree = treeDir(tmpDir)
  mkdirSync(tree, { recursive: true, mode: 0o700 })
  const manifestEntries: ManifestEntry[] = []
  const written: string[] = []
  let files = 0
  let bytesCopied = 0

  for (const entry of input.walk.entries) {
    const src = join(root, entry.path)
    const dst = join(tree, entry.path)
    if (entry.type === 'dir') {
      mkdirSync(dst, { mode: 0o700 })
      written.push(dst)
      manifestEntries.push(entry)
      continue
    }
    if (entry.type === 'symlink') {
      symlinkSync(entry.target!, dst)
      manifestEntries.push(entry)
      continue
    }
    const { sha256, bytes } = hashFile(src, entry.size)
    const previous = input.previous?.manifest.get(entry.path)
    let linked = false
    if (previous?.type === 'file' && previous.sha256 === sha256 && tier === 'hardlink') {
      try {
        linkSync(join(treeDir(input.previous!.dir), entry.path), dst)
        linked = true
      } catch (error) {
        if (!['EXDEV', 'EMLINK', 'EPERM', 'ENOENT'].includes(errnoOf(error) ?? '')) throw error
      }
    }
    if (!linked) {
      if (tier === 'reflink') {
        copyFileSync(src, dst, constants.COPYFILE_FICLONE_FORCE)
      } else {
        if (bytes) writeFileSync(dst, bytes, { mode: 0o400 })
        else copyFileSync(src, dst)
        bytesCopied += entry.size
        written.push(dst)
      }
      chmodSync(dst, 0o444)
    }
    manifestEntries.push({ ...entry, sha256 })
    files++
    if (input.onFile) await input.onFile(files)
  }

  for (const entry of input.walk.entries) {
    let now: StatStamp | undefined
    try {
      now = stampOf(lstatSync(join(root, entry.path), { bigint: true }))
    } catch {
      throw new UnstableError(entry.path)
    }
    if (!sameStamp(now, entry)) throw new UnstableError(entry.path)
  }

  const manifest: Manifest = {
    version: 1,
    workspace: input.workspace,
    seq: input.seq,
    root: input.walk.root,
    policy: input.policy,
    entries: manifestEntries,
  }
  writeFileSync(manifestPath(tmpDir), JSON.stringify(manifest), { mode: 0o400 })
  written.push(manifestPath(tmpDir), tree, tmpDir)
  await makeDurable(tmpDir, written)
  if (input.beforeRename) await input.beforeRename()
  if (existsSync(input.finalDir)) rmSync(input.finalDir, { recursive: true, force: true })
  renameSync(tmpDir, input.finalDir)
  fsyncPath(input.storeDir)
  return { files, bytesCopied }
}

async function makeDurable(dir: string, written: string[]): Promise<void> {
  const fd = openSync(dir, 'r')
  try {
    if (await syncFilesystem(fd)) return
  } finally {
    closeSync(fd)
  }
  for (const path of written) fsyncPath(path)
}

export function fsyncPath(path: string): void {
  const fd = openSync(path, 'r')
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

export function verifySnapshot(snapshotDir: string): { mismatched: string[]; missing: string[] } {
  const mismatched: string[] = []
  const missing: string[] = []
  let manifest: Manifest
  try {
    manifest = readManifest(snapshotDir)
  } catch {
    return { mismatched: [], missing: ['manifest.json'] }
  }
  const tree = treeDir(snapshotDir)
  for (const entry of manifest.entries) {
    const path = join(tree, entry.path)
    let stat
    try {
      stat = lstatSync(path)
    } catch {
      missing.push(entry.path)
      continue
    }
    if (entry.type === 'dir') {
      if (!stat.isDirectory()) mismatched.push(entry.path)
    } else if (entry.type === 'symlink') {
      if (!stat.isSymbolicLink() || readlinkSync(path) !== entry.target) mismatched.push(entry.path)
    } else if (!stat.isFile() || stat.size !== entry.size || hashFile(path, stat.size).sha256 !== entry.sha256) {
      mismatched.push(entry.path)
    }
  }
  return { mismatched, missing }
}

/**
 * Splits sorted tree entries by a policy, evaluated over that tree with its own `.gitignore` files
 * (read through `readGitignore`). Anything at or under a `carry` path is dropped too.
 */
export function partitionEntries<T extends WalkEntry>(
  entries: readonly T[],
  compiled: CompiledPolicy,
  readGitignore: (path: string) => string | undefined,
  carry: ReadonlySet<string> = new Set(),
): { keep: T[]; topmost: string[]; dropped: number } {
  const types = new Map(entries.map((e) => [e.path, e.type]))
  const dirIgnores = new Map<string, readonly GitignoreFile[]>()
  const droppedPaths = new Set<string>()
  const ignoresFor = (dir: string): readonly GitignoreFile[] => {
    const cached = dirIgnores.get(dir)
    if (cached) return cached
    const parent = dir === '' ? undefined : dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : ''
    const inherited = parent === undefined ? [] : ignoresFor(parent)
    const gitignorePath = dir === '' ? '.gitignore' : `${dir}/.gitignore`
    const result = withGitignore(compiled, inherited, dir, () => (types.get(gitignorePath) === 'file' ? readGitignore(gitignorePath) : undefined))
    dirIgnores.set(dir, result)
    return result
  }
  const keep: T[] = []
  const topmost: string[] = []
  for (const entry of entries) {
    const slash = entry.path.lastIndexOf('/')
    const parent = slash === -1 ? '' : entry.path.slice(0, slash)
    if (parent !== '' && droppedPaths.has(parent)) {
      droppedPaths.add(entry.path)
      continue
    }
    if (carry.has(entry.path) || isExcluded(compiled, ignoresFor(parent), entry.path, entry.path.slice(slash + 1), entry.type === 'dir')) {
      droppedPaths.add(entry.path)
      topmost.push(entry.path)
      continue
    }
    keep.push(entry)
  }
  return { keep, topmost, dropped: droppedPaths.size }
}

/** Copies (or reflinks) entries from a snapshot into `dest`; never hardlinks. Directory modes and times are set last. */
export function materialise(
  entries: readonly ManifestEntry[],
  snapshotDir: string,
  dest: string,
  tier: Tier,
): { files: number; bytesCopied: number } {
  let files = 0
  let bytesCopied = 0
  const dirs: ManifestEntry[] = []
  for (const entry of entries) {
    const target = join(dest, entry.path)
    if (entry.type === 'dir') {
      mkdirSync(target, { mode: 0o700 })
      dirs.push(entry)
    } else if (entry.type === 'symlink') {
      symlinkSync(entry.target!, target)
    } else {
      bytesCopied += materialiseFile(snapshotDir, entry, target, tier)
      files++
    }
  }
  for (const entry of dirs.reverse()) {
    const target = join(dest, entry.path)
    chmodSync(target, entry.mode & 0o7777)
    setMtime(target, entry.mtimeNs)
  }
  return { files, bytesCopied }
}

/** One regular file from a snapshot, by reflink or copy, with its mode and mtime; returns the bytes copied. */
export function materialiseFile(snapshotDir: string, entry: ManifestEntry, target: string, tier: Tier): number {
  copyFileSync(join(treeDir(snapshotDir), entry.path), target, tier === 'reflink' ? constants.COPYFILE_FICLONE : 0)
  chmodSync(target, entry.mode & 0o7777)
  setMtime(target, entry.mtimeNs)
  return tier === 'reflink' ? 0 : entry.size
}

export function setMtime(path: string, mtimeNs: string): void {
  setTimesNs(path, BigInt(mtimeNs))
}
