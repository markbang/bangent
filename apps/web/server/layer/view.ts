import { chmodSync, lstatSync, mkdirSync, renameSync, rmSync, type Stats } from 'node:fs'
import { join } from 'node:path'
import { exchangeNow, isOpaqueDir, setOpaqueDir } from '../workspace/native'

/**
 * The main folder (`lower`) seen through a chat's layer (`upper`), by overlayfs rules: an entry of `upper` hides the `lower`
 * entry of its name, a whiteout hides it and shows nothing, and two directories merge unless the upper one is opaque. This is
 * what a command sees in its mount; the server reads and writes the same view without one.
 */
export type View = { lower: string; upper: string }

export type ViewDir = { kind: 'dir'; upper?: string; lower?: string }
export type ViewNode = { kind: 'absent' } | ViewDir | { kind: 'file' | 'symlink' | 'other'; abs: string; stat: Stats }

const absent: ViewNode = { kind: 'absent' }

export const rootOf = (view: View): ViewDir => ({ kind: 'dir', upper: view.upper, lower: view.lower })

export const isWhiteoutStat = (stat: Stats) => stat.isCharacterDevice() && stat.rdev === 0

function lstatOrNull(path: string): Stats | null {
  try {
    return lstatSync(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || (error as NodeJS.ErrnoException).code === 'ENOTDIR') return null
    throw error
  }
}

const leaf = (abs: string, stat: Stats): ViewNode => ({ kind: stat.isFile() ? 'file' : stat.isSymbolicLink() ? 'symlink' : 'other', abs, stat })

export function childOf(dir: ViewDir, name: string): ViewNode {
  const upperPath = dir.upper === undefined ? undefined : join(dir.upper, name)
  const upper = upperPath === undefined ? null : lstatOrNull(upperPath)
  if (upper && isWhiteoutStat(upper)) return absent
  if (upper && !upper.isDirectory()) return leaf(upperPath!, upper)
  const opaque = upper !== null && isOpaqueDir(upperPath!)
  const lowerPath = dir.lower === undefined || opaque ? undefined : join(dir.lower, name)
  const lower = lowerPath === undefined ? null : lstatOrNull(lowerPath)
  const lowerDir = lower !== null && lower.isDirectory() ? lowerPath : undefined
  if (upper) return { kind: 'dir', upper: upperPath, ...(lowerDir !== undefined && { lower: lowerDir }) }
  if (!lower || isWhiteoutStat(lower)) return absent
  return lowerDir !== undefined ? { kind: 'dir', lower: lowerDir } : leaf(lowerPath!, lower)
}

/** `rel` (`a/b`, `''` for the root) in the view; a path through something that is not a directory is absent. */
export function lookup(view: View, rel: string): ViewNode {
  let node: ViewNode = rootOf(view)
  for (const name of rel === '' ? [] : rel.split('/')) {
    if (node.kind !== 'dir') return absent
    node = childOf(node, name)
  }
  return node
}

/**
 * A new directory `name` in `dir`, whose upper directory exists. Over a whiteout it is opaque, so the lower directory the
 * whiteout hid stays hidden, and it replaces the whiteout in one exchange.
 */
export function makeUpperDir(dir: ViewDir, name: string): ViewDir & { upper: string } {
  const path = join(dir.upper!, name)
  const existing = lstatOrNull(path)
  if (existing === null) {
    mkdirSync(path)
    return { kind: 'dir', upper: path }
  }
  const temp = join(dir.upper!, `.bangent-dir-${crypto.randomUUID()}`)
  mkdirSync(temp)
  try {
    setOpaqueDir(temp)
    if (!exchangeNow(temp, path)) {
      rmSync(path)
      renameSync(temp, path)
    }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
  return { kind: 'dir', upper: path }
}

/** Copies a lower directory up: an upper directory of its name and mode, which then merges with it. */
export function copyUpDir(dir: ViewDir, name: string, lower: ViewDir): ViewDir & { upper: string } {
  const path = join(dir.upper!, name)
  mkdirSync(path)
  chmodSync(path, lstatSync(lower.lower!).mode & 0o7777)
  return { kind: 'dir', upper: path, ...(lower.lower !== undefined && { lower: lower.lower }) }
}
