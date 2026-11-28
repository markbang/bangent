import { readdirSync, realpathSync } from 'node:fs'
import { join } from 'node:path'

export const maxFiles = 50
export const maxScannedEntries = 5_000
export const ignoredDirectories: ReadonlySet<string> = new Set(['node_modules', 'dist', '.git', '.data'])

export class InvalidFileQueryError extends Error {}

export type ListFilesOptions = {
  /** Directory the listing is relative to. Defaults to `BANGENT_FILES_ROOT`, else the repository root. */
  root?: string
  limit?: number
  /** Files and directories visited before the walk stops; ignored directories are neither entered nor counted. */
  scanLimit?: number
}

/** This file's directory is `packages/server/src/files`, so the repository root is four levels up. */
export const repositoryRoot = join(import.meta.dir, '..', '..', '..', '..')

/** `BANGENT_FILES_ROOT`, else the repository root, wherever the server was launched from. */
export function defaultFilesRoot(): string {
  return process.env.BANGENT_FILES_ROOT ?? repositoryRoot
}

/** A query is a search string, never a path: absolute paths and `..` segments are refused. */
export function assertSafeQuery(query: string): void {
  if (/^[\\/]/.test(query) || /^[A-Za-z]:/.test(query)) {
    throw new InvalidFileQueryError(`Query ${JSON.stringify(query)} is an absolute path; search with a relative fragment.`)
  }
  if (query.split(/[\\/]/).includes('..')) {
    throw new InvalidFileQueryError(`Query ${JSON.stringify(query)} contains a ".." segment.`)
  }
}

const byLengthThenPath = (a: string, b: string) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0)

/**
 * Lists regular files under the root whose relative POSIX path contains `query`, case-insensitively.
 * Walks breadth-first so the scan bound keeps the shallowest entries; every file and directory visited
 * counts toward it, so a tree of empty directories still stops. Symlinks are skipped, never followed.
 * Results are the shortest paths first, capped at `limit`.
 * A missing or unreadable root lists nothing.
 */
export function listFiles(query = '', { root = defaultFilesRoot(), limit = maxFiles, scanLimit = maxScannedEntries }: ListFilesOptions = {}): string[] {
  assertSafeQuery(query)
  let base: string
  try {
    base = realpathSync(root)
  } catch {
    return []
  }
  const needle = query.toLowerCase()
  const matches: string[] = []
  let scanned = 0
  const pending: string[] = ['']

  for (let next = 0; next < pending.length && scanned < scanLimit; next++) {
    const dir = pending[next]!
    let entries
    try {
      entries = readdirSync(join(base, dir), { withFileTypes: true })
    } catch {
      continue
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
      const directory = entry.isDirectory()
      if (directory ? ignoredDirectories.has(entry.name) : !entry.isFile()) continue
      if (++scanned > scanLimit) break
      const path = dir === '' ? entry.name : `${dir}/${entry.name}`
      if (directory) pending.push(path)
      else if (path.toLowerCase().includes(needle)) matches.push(path)
    }
  }

  return matches.sort(byLengthThenPath).slice(0, limit)
}
