import { readdirSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { isViewerPath } from '@bangent/protocol'
import type { DirectoryEntry } from '@bangent/protocol'

export const maxFiles = 50
export const maxScannedEntries = 5000
export const ignoredDirectories: ReadonlySet<string> = new Set(['node_modules', 'dist', '.git', '.data'])

export class InvalidFileQueryError extends Error {}

export type ListFilesOptions = {
  /** Directory the listing is relative to: the session's. */
  root: string
  limit?: number
  /** Files and directories visited before the walk stops; ignored directories are neither entered nor counted. */
  scanLimit?: number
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

export function listDirectory(root: string, directory: string): Array<DirectoryEntry> {
  assertSafeQuery(directory)
  const segments = directory ? directory.split('/') : []
  if ((directory && !isViewerPath(directory, 'folder')) || segments.some(name => ignoredDirectories.has(name))) {
    throw new InvalidFileQueryError('Expected a project-relative directory.')
  }
  const path = join(realpathSync(root), ...segments)
  try {
    if (realpathSync(path) !== path) {throw new InvalidFileQueryError('Linked directories cannot be listed.')}
    const entries: Array<DirectoryEntry> = []
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const kind = entry.isDirectory() ? 'folder' : 'file'
      if (kind === 'folder' ? ignoredDirectories.has(entry.name) : !entry.isFile()) {continue}
      const child = directory ? `${directory}/${entry.name}` : entry.name
      if (isViewerPath(child, kind)) {entries.push({ name: entry.name, kind })}
    }
    return entries.sort((a, b) => a.kind === b.kind ? a.name.localeCompare(b.name, 'en', { numeric: true }) : a.kind === 'folder' ? -1 : 1)
  } catch (error) {
    if (error instanceof InvalidFileQueryError) {throw error}
    throw new InvalidFileQueryError('Cannot list this project directory.')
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
export function listFiles(query: string, { root, limit = maxFiles, scanLimit = maxScannedEntries }: ListFilesOptions): Array<string> {
  assertSafeQuery(query)
  let base: string
  try {
    base = realpathSync(root)
  } catch {
    return []
  }
  const needle = query.toLowerCase()
  const matches: Array<string> = []
  let scanned = 0
  const pending: Array<string> = ['']

  for (let next = 0; next < pending.length && scanned < scanLimit; next++) {
    const dir = pending[next]
    let entries
    try {
      entries = readdirSync(join(base, dir), { withFileTypes: true })
    } catch {
      continue
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
      const directory = entry.isDirectory()
      if (directory ? ignoredDirectories.has(entry.name) : !entry.isFile()) {continue}
      if (++scanned > scanLimit) {break}
      const path = dir === '' ? entry.name : `${dir}/${entry.name}`
      if (!isViewerPath(path, directory ? 'folder' : 'file')) {continue}
      if (directory) {pending.push(path)}
      else if (path.toLowerCase().includes(needle)) {matches.push(path)}
    }
  }

  return matches.sort(byLengthThenPath).slice(0, limit)
}
