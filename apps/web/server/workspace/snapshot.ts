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
  readSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeSync,
} from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { errnoOf } from './errors'
import type { GitignoreFile } from './gitignore'
import { makeWhiteout, setOpaqueDir, setTimesNs } from './native'
import { type Blob, PackReader, PackWriter, packLimit, packPath, packsDir } from './pack'
import type { CompiledPolicy } from './policy'
import type { ExclusionPolicy, Tier, WorkspaceId } from './types'
import { isExcluded, sameStamp, type StatStamp, stampOf, type WalkEntry, withGitignore } from './walk'

/** A file entry has `sha256`; a packed file also has `blob`, a large file (and every file of a version 1 manifest) is under `tree/`. */
export type ManifestEntry = WalkEntry & { sha256?: string; blob?: Blob }

/** Version 3 adds `whiteout` entries and `opaque` directories. */
export type Manifest = {
  version: 1 | 2 | 3
  workspace: WorkspaceId
  seq: number
  root: StatStamp
  policy: ExclusionPolicy
  entries: ManifestEntry[]
}

const inlineLimit = 8 * 1024 * 1024
const chunkSize = 1024 * 1024

export const treeDir = (snapshotDir: string) => join(snapshotDir, 'tree')
const storeOf = (snapshotDir: string) => dirname(snapshotDir)
export const manifestPath = (snapshotDir: string) => join(snapshotDir, 'manifest.json')

export function readManifest(snapshotDir: string): Manifest {
  return JSON.parse(readFileSync(manifestPath(snapshotDir), 'utf8')) as Manifest
}

export function hashFile(path: string, size: number): { sha256: string; bytes?: Buffer } {
  const hasher = new Bun.CryptoHasher('sha256')
  if (size <= inlineLimit) {
    const bytes = readExactly(path, size)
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

/**
 * Reads up to `size` bytes, the size the walk recorded, without a second read for EOF. A file that grew or
 * shrank since the walk changes its size or times, which the stability pass detects.
 */
function readExactly(path: string, size: number): Buffer {
  const bytes = Buffer.allocUnsafe(size)
  let read = 0
  if (size > 0) {
    const fd = openSync(path, 'r')
    try {
      while (read < size) {
        const n = readSync(fd, bytes, read, size - read, null)
        if (n === 0) break
        read += n
      }
    } finally {
      closeSync(fd)
    }
  }
  return read === size ? bytes : bytes.subarray(0, read)
}

/** Creates a new file holding `bytes`: one create, the writes, an optional `fsync`, one close. */
function writeNewFile(path: string, bytes: Buffer, mode: number, sync = false): void {
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, mode)
  try {
    let written = 0
    while (written < bytes.length) written += writeSync(fd, bytes, written, bytes.length - written)
    if (sync) fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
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

/**
 * Writes `packs/<seq>` and `<seq>.tmp`, checks stability, makes both durable and renames `<seq>.tmp` to `<seq>`.
 * No history row is written here; on any failure the pack and `<seq>.tmp` are deleted.
 */
export async function writeSnapshot(input: SnapshotInput): Promise<SnapshotOutput> {
  const { root, tmpDir, tier, storeDir } = input
  rmSync(tmpDir, { recursive: true, force: true })
  mkdirSync(tmpDir, { mode: 0o700 })
  mkdirSync(packsDir(storeDir), { recursive: true, mode: 0o700 })
  const pack = new PackWriter(packPath(storeDir, input.seq), input.seq)
  rmSync(pack.path, { force: true })
  try {
    return await writeSnapshotInto(input, pack)
  } catch (error) {
    pack.abort()
    rmSync(tmpDir, { recursive: true, force: true })
    throw error
  }

  async function writeSnapshotInto(input: SnapshotInput, pack: PackWriter): Promise<SnapshotOutput> {
    const tree = treeDir(tmpDir)
    const previousBySha = new Map<string, Blob>()
    for (const entry of input.previous?.manifest.values() ?? []) if (entry.blob && entry.sha256) previousBySha.set(entry.sha256, entry.blob)
    const manifestEntries: ManifestEntry[] = []
    const treeFiles: string[] = []
    const treeDirs = new Set<string>()
    let files = 0
    let treeBytes = 0

    for (const entry of input.walk.entries) {
      if (entry.type !== 'file') {
        manifestEntries.push(entry)
        continue
      }
      const src = join(root, entry.path)
      if (entry.size <= packLimit) {
        const { sha256, bytes } = hashFile(src, entry.size)
        const blob = previousBySha.get(sha256) ?? pack.lookup(sha256) ?? (entry.size === 0 ? emptyBlob : pack.append(sha256, bytes!))
        manifestEntries.push({ ...entry, sha256, blob })
      } else {
        const { sha256, bytes } = hashFile(src, entry.size)
        const dst = join(tree, entry.path)
        for (let dir = dirname(dst); dir.length >= tree.length && !treeDirs.has(dir); dir = dirname(dir)) treeDirs.add(dir)
        mkdirSync(dirname(dst), { recursive: true, mode: 0o700 })
        const previous = input.previous?.manifest.get(entry.path)
        let linked = false
        if (previous?.type === 'file' && !previous.blob && previous.sha256 === sha256 && tier === 'hardlink') {
          try {
            linkSync(join(treeDir(input.previous!.dir), entry.path), dst)
            linked = true
          } catch (error) {
            if (!['EXDEV', 'EMLINK', 'EPERM', 'ENOENT'].includes(errnoOf(error) ?? '')) throw error
          }
        }
        if (!linked) {
          if (tier === 'reflink') copyFileSync(src, dst, constants.COPYFILE_FICLONE_FORCE)
          else if (bytes) writeNewFile(dst, bytes, 0o444)
          else copyFileSync(src, dst)
          chmodSync(dst, 0o444)
          if (tier !== 'reflink') treeBytes += entry.size
          treeFiles.push(dst)
        }
        manifestEntries.push({ ...entry, sha256 })
      }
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

    if (pack.finish()) fsyncPath(packsDir(storeDir))
    for (const path of treeFiles) fsyncPath(path)
    for (const dir of [...treeDirs].sort((a, b) => b.length - a.length)) fsyncPath(dir)
    const manifest: Manifest = {
      version: 3,
      workspace: input.workspace,
      seq: input.seq,
      root: input.walk.root,
      policy: input.policy,
      entries: manifestEntries,
    }
    writeNewFile(manifestPath(tmpDir), Buffer.from(JSON.stringify(manifest)), 0o400, true)
    fsyncPath(tmpDir)
    if (input.beforeRename) await input.beforeRename()
    if (existsSync(input.finalDir)) rmSync(input.finalDir, { recursive: true, force: true })
    renameSync(tmpDir, input.finalDir)
    fsyncPath(storeDir)
    return { files, bytesCopied: pack.bytes + treeBytes }
  }
}

/** Empty files have no bytes to store; pack 0 never exists, and readers return an empty buffer for length 0. */
const emptyBlob: Blob = { pack: 0, offset: 0 }

/** Deletes a snapshot that has no history row, and the pack only it can reference. */
export function discardSnapshot(snapshotDir: string): void {
  rmSync(snapshotDir, { recursive: true, force: true })
  const seq = Number(basename(snapshotDir))
  if (Number.isInteger(seq)) rmSync(packPath(storeOf(snapshotDir), seq), { force: true })
}

export function fsyncPath(path: string): void {
  const fd = openSync(path, 'r')
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

/** A file's bytes as stored in a snapshot: from its pack, or from `tree/`. */
export function readSnapshotFile(snapshotDir: string, entry: ManifestEntry, packs: PackReader): Buffer {
  if (entry.blob) return packs.read(entry.blob, entry.size)
  return readFileSync(join(treeDir(snapshotDir), entry.path))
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
  const packs = new PackReader(storeOf(snapshotDir))
  try {
    for (const entry of manifest.entries) {
      if (entry.type !== 'file') continue
      if (entry.blob) {
        let bytes: Buffer
        try {
          bytes = packs.read(entry.blob, entry.size)
        } catch {
          missing.push(entry.path)
          continue
        }
        if (bytes.length !== entry.size || new Bun.CryptoHasher('sha256').update(bytes).digest('hex') !== entry.sha256) mismatched.push(entry.path)
        continue
      }
      const path = join(tree, entry.path)
      let stat
      try {
        stat = lstatSync(path)
      } catch {
        missing.push(entry.path)
        continue
      }
      if (!stat.isFile() || stat.size !== entry.size || hashFile(path, stat.size).sha256 !== entry.sha256) mismatched.push(entry.path)
    }
  } finally {
    packs.close()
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

/** Writes entries from a snapshot into `dest` by copy (or reflink for `tree/` files); never hardlinks. Directory modes and times are set last. */
export function materialise(
  entries: readonly ManifestEntry[],
  snapshotDir: string,
  dest: string,
  tier: Tier,
): { files: number; bytesCopied: number } {
  let files = 0
  let bytesCopied = 0
  const dirs: ManifestEntry[] = []
  const packs = new PackReader(storeOf(snapshotDir))
  try {
    for (const entry of entries) {
      const target = join(dest, entry.path)
      if (entry.type === 'dir') {
        mkdirSync(target, { mode: 0o700 })
        if (entry.opaque) setOpaqueDir(target)
        dirs.push(entry)
      } else if (entry.type === 'symlink') {
        symlinkSync(entry.target!, target)
      } else if (entry.type === 'whiteout') {
        makeWhiteout(target)
      } else {
        bytesCopied += writeFileFromSnapshot(snapshotDir, entry, target, tier, packs)
        files++
      }
    }
  } finally {
    packs.close()
  }
  for (const entry of dirs.reverse()) {
    const target = join(dest, entry.path)
    chmodSync(target, entry.mode & 0o7777)
    setMtime(target, entry.mtimeNs)
  }
  return { files, bytesCopied }
}

/** One regular file from a snapshot, with its mode and mtime; returns the bytes copied. */
export function materialiseFile(snapshotDir: string, entry: ManifestEntry, target: string, tier: Tier): number {
  const packs = new PackReader(storeOf(snapshotDir))
  try {
    return writeFileFromSnapshot(snapshotDir, entry, target, tier, packs)
  } finally {
    packs.close()
  }
}

function writeFileFromSnapshot(snapshotDir: string, entry: ManifestEntry, target: string, tier: Tier, packs: PackReader): number {
  if (entry.blob) {
    const bytes = packs.read(entry.blob, entry.size)
    if (bytes.length !== entry.size) throw new Error(`pack ${entry.blob.pack} is shorter than ${entry.path} needs`)
    writeNewFile(target, bytes, 0o600)
  } else {
    copyFileSync(join(treeDir(snapshotDir), entry.path), target, tier === 'reflink' ? constants.COPYFILE_FICLONE : 0)
  }
  chmodSync(target, entry.mode & 0o7777)
  setMtime(target, entry.mtimeNs)
  return entry.blob || tier !== 'reflink' ? entry.size : 0
}

export function setMtime(path: string, mtimeNs: string): void {
  setTimesNs(path, BigInt(mtimeNs))
}
