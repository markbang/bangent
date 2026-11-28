import { chmodSync, type Dirent, lstatSync, mkdirSync, readdirSync, rmdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { errnoOf } from './errors'

export function lexists(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch {
    return false
  }
}

export function fileId(path: string): string | undefined {
  try {
    const stat = lstatSync(path, { bigint: true })
    return `${stat.dev}:${stat.ino}`
  } catch {
    return undefined
  }
}

export function ensureParent(path: string, mode = 0o755): void {
  mkdirSync(dirname(path), { recursive: true, mode })
}

/**
 * Deletes a tree but never an entry named `.git` (nor the directories leading to one).
 * Returns the paths kept, which is empty when the whole tree is gone.
 */
export function removeTreeExceptGit(path: string): string[] {
  const kept: string[] = []
  const visit = (current: string): boolean => {
    let stat
    try {
      stat = lstatSync(current)
    } catch (error) {
      if (errnoOf(error) === 'ENOENT') return true
      throw error
    }
    if (!stat.isDirectory()) {
      rmSync(current, { force: true })
      return true
    }
    try {
      chmodSync(current, 0o700)
    } catch {}
    let clean = true
    for (const entry of readdirSync(current, { withFileTypes: true }) as Dirent[]) {
      const child = join(current, entry.name)
      if (entry.name === '.git') {
        kept.push(child)
        clean = false
        continue
      }
      if (!visit(child)) clean = false
    }
    if (clean) rmdirSync(current)
    return clean
  }
  visit(path)
  return kept
}

/** Removes empty directories bottom-up; returns true when `path` itself is gone. Never removes a file. */
export function pruneEmptyDirs(path: string): boolean {
  let stat
  try {
    stat = lstatSync(path)
  } catch {
    return true
  }
  if (!stat.isDirectory()) return false
  let empty = true
  for (const name of readdirSync(path)) {
    if (!pruneEmptyDirs(join(path, name))) empty = false
  }
  if (!empty) return false
  rmdirSync(path)
  return true
}
