import { type BigIntStats, type Dirent, lstatSync, readdirSync, readFileSync, readlinkSync } from 'node:fs'
import { join } from 'node:path'
import { type GitignoreFile, isGitignored, parseGitignore } from './gitignore'
import { isOpaqueDir, isWhiteout } from './native'
import type { CompiledPolicy } from './policy'
import type { SkippedKind } from './types'

/** `whiteout` and an `opaque` directory are the marks of an overlay upper directory (`native.ts`). */
export type EntryType = 'dir' | 'file' | 'symlink' | 'whiteout'

export type StatStamp = { mode: number; size: number; mtimeNs: string; ctimeNs: string; ino: string }

export type WalkEntry = StatStamp & { path: string; type: EntryType; target?: string; opaque?: true }

export type WalkResult = {
  root: StatStamp
  entries: WalkEntry[]
  /** Top-most excluded paths in the live tree, every `.git` among them, plus skipped special files. */
  carry: string[]
  skipped: { path: string; kind: SkippedKind }[]
  pruned: number
}

export function stampOf(stat: BigIntStats): StatStamp {
  return {
    mode: Number(stat.mode & 0o7777n),
    size: Number(stat.size),
    mtimeNs: stat.mtimeNs.toString(),
    ctimeNs: stat.ctimeNs.toString(),
    ino: `${stat.dev}:${stat.ino}`,
  }
}

export function sameStamp(a: StatStamp, b: StatStamp): boolean {
  return a.mode === b.mode && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && a.ino === b.ino
}

/** The `.git` rule, then the exclude list, then `.gitignore`; rules form a union. */
export function isExcluded(
  compiled: CompiledPolicy,
  gitignores: readonly GitignoreFile[],
  path: string,
  name: string,
  isDirectory: boolean,
): boolean {
  if (name === '.git') return true
  if (compiled.names.has(name) || compiled.paths.has(path)) return true
  return compiled.policy.respectGitignore && gitignores.length > 0 && isGitignored(gitignores, path, isDirectory)
}

export function withGitignore(
  compiled: CompiledPolicy,
  inherited: readonly GitignoreFile[],
  dirPath: string,
  read: () => string | undefined,
): readonly GitignoreFile[] {
  if (!compiled.policy.respectGitignore) return inherited
  const text = read()
  if (text === undefined) return inherited
  const file = parseGitignore(dirPath, text)
  return file.rules.length === 0 ? inherited : [...inherited, file]
}

const join2 = (dir: string, name: string) => (dir === '' ? name : `${dir}/${name}`)

/**
 * Walks the project without following symlinks. Excluded names are dropped from each directory listing
 * before anything is stat-ed, so an excluded directory is never listed, stat-ed or read.
 */
export function walkProject(root: string, compiled: CompiledPolicy): WalkResult {
  const entries: WalkEntry[] = []
  const carry: string[] = []
  const skipped: WalkResult['skipped'] = []
  let pruned = 0
  const rootStamp = stampOf(lstatSync(root, { bigint: true }))
  const stack: { path: string; gitignores: readonly GitignoreFile[] }[] = [{ path: '', gitignores: [] }]

  while (stack.length > 0) {
    const dir = stack.pop()!
    const abs = dir.path === '' ? root : join(root, dir.path)
    const dirents = readdirSync(abs, { withFileTypes: true }) as Dirent[]
    const gitignores = withGitignore(compiled, dir.gitignores, dir.path, () => {
      const entry = dirents.find((d) => d.name === '.gitignore')
      if (!entry || !(entry.isFile() || isUnknown(entry))) return undefined
      try {
        const stat = lstatSync(join(abs, '.gitignore'))
        return stat.isFile() ? readFileSync(join(abs, '.gitignore'), 'utf8') : undefined
      } catch {
        return undefined
      }
    })

    for (const dirent of dirents) {
      const name = dirent.name
      const path = join2(dir.path, name)
      const full = join(abs, name)
      let stat: BigIntStats | undefined
      let isDirectory = dirent.isDirectory()
      if (isUnknown(dirent)) {
        stat = lstatSync(full, { bigint: true })
        isDirectory = stat.isDirectory()
      }
      if (isExcluded(compiled, gitignores, path, name, isDirectory)) {
        carry.push(path)
        pruned++
        continue
      }
      stat ??= lstatSync(full, { bigint: true })
      if (stat.isDirectory()) {
        entries.push({ path, type: 'dir', ...stampOf(stat), ...(isOpaqueDir(full) && { opaque: true as const }) })
        stack.push({ path, gitignores })
      } else if (stat.isFile()) {
        entries.push({ path, type: 'file', ...stampOf(stat) })
      } else if (stat.isSymbolicLink()) {
        entries.push({ path, type: 'symlink', target: readlinkSync(full), ...stampOf(stat) })
      } else if (isWhiteout(stat)) {
        entries.push({ path, type: 'whiteout', ...stampOf(stat) })
      } else {
        skipped.push({ path, kind: stat.isSocket() ? 'socket' : stat.isFIFO() ? 'fifo' : 'device' })
        carry.push(path)
      }
    }
  }

  sortByPathBytes(entries)
  carry.sort()
  skipped.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  return { root: rootStamp, entries, carry, skipped, pruned }
}

export function sortByPathBytes<T extends { path: string }>(items: T[]): void {
  const keys = new Map(items.map((item) => [item, Buffer.from(item.path)]))
  items.sort((a, b) => Buffer.compare(keys.get(a)!, keys.get(b)!))
}

function isUnknown(dirent: Dirent): boolean {
  return !(
    dirent.isFile() ||
    dirent.isDirectory() ||
    dirent.isSymbolicLink() ||
    dirent.isFIFO() ||
    dirent.isSocket() ||
    dirent.isCharacterDevice() ||
    dirent.isBlockDevice()
  )
}
