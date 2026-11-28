import { createHash } from 'node:crypto'
import { closeSync, lstatSync, openSync, readdirSync, readlinkSync, readSync, type Stats } from 'node:fs'
import { join } from 'node:path'
import { childOf, type ViewNode } from './view'

/**
 * Main's version of a path when a chat first changed it, which an apply compares main against: a file's bytes and mode, a
 * link's target, absence, or for a directory the chat removed or replaced, a digest of every entry's type, mode, size and
 * mtime under it. `unknown` when main changed it during the command that changed it in the chat.
 */
export type Base =
  | { kind: 'absent' }
  | { kind: 'file'; sha256: string; mode: number }
  | { kind: 'symlink'; target: string }
  | { kind: 'dir'; digest: string }
  | { kind: 'other'; digest: string }
  | { kind: 'unknown' }

const absent: ViewNode = { kind: 'absent' }

/** `rel` in the main folder alone, by the rules of the view: nothing is reached through a link or a file. */
export function mainNode(main: string, rel: string): ViewNode {
  let node: ViewNode = { kind: 'dir', lower: main }
  for (const name of rel.split('/')) {
    if (node.kind !== 'dir') return absent
    node = childOf(node, name)
  }
  return node
}

export function sha256Of(path: string): string {
  const hash = createHash('sha256')
  const fd = openSync(path, 'r')
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024)
    for (let read; (read = readSync(fd, buffer, 0, buffer.length, null)) > 0; ) hash.update(buffer.subarray(0, read))
  } finally {
    closeSync(fd)
  }
  return hash.digest('hex')
}

const statLine = (rel: string, stat: Stats, target = '') => `${rel}\0${stat.mode}\0${stat.size}\0${stat.mtimeMs}\0${stat.rdev}\0${target}\n`

/** A directory's entries, without their bytes; `newest` is the latest change time among them. */
export function treeDigest(dir: string): { digest: string; newest: number } {
  const hash = createHash('sha256')
  let newest = lstatSync(dir).ctimeMs
  const visit = (rel: string) => {
    for (const name of readdirSync(join(dir, rel)).sort()) {
      const path = rel === '' ? name : `${rel}/${name}`
      const full = join(dir, path)
      const stat = lstatSync(full)
      newest = Math.max(newest, stat.ctimeMs)
      hash.update(statLine(path, stat, stat.isSymbolicLink() ? readlinkSync(full) : ''))
      if (stat.isDirectory()) visit(path)
    }
  }
  visit('')
  return { digest: hash.digest('hex'), newest }
}

/** Main's version of `rel` now; `unknown` if it changed at or after `since` (ms), or, for an absent path, its directory did. */
export function stateOf(main: string, rel: string, since?: number): Base {
  const node = mainNode(main, rel)
  const recent = (ctimeMs: number) => since !== undefined && ctimeMs >= since
  switch (node.kind) {
    case 'absent': {
      const slash = rel.lastIndexOf('/')
      const parent = mainNode(main, slash === -1 ? '' : rel.slice(0, slash))
      return parent.kind === 'dir' && recent(lstatSync(parent.lower!).ctimeMs) ? { kind: 'unknown' } : { kind: 'absent' }
    }
    case 'dir': {
      const { digest, newest } = treeDigest(node.lower!)
      return recent(newest) ? { kind: 'unknown' } : { kind: 'dir', digest }
    }
    case 'file':
      return recent(node.stat.ctimeMs) ? { kind: 'unknown' } : { kind: 'file', sha256: sha256Of(node.abs), mode: node.stat.mode & 0o7777 }
    case 'symlink':
      return recent(node.stat.ctimeMs) ? { kind: 'unknown' } : { kind: 'symlink', target: readlinkSync(node.abs) }
    case 'other':
      return recent(node.stat.ctimeMs) ? { kind: 'unknown' } : { kind: 'other', digest: createHash('sha256').update(statLine(rel, node.stat)).digest('hex') }
  }
}

export function sameBase(a: Base, b: Base): boolean {
  if (a.kind !== b.kind) return false
  switch (a.kind) {
    case 'file':
      return a.sha256 === (b as typeof a).sha256 && a.mode === (b as typeof a).mode
    case 'symlink':
      return a.target === (b as typeof a).target
    case 'dir':
    case 'other':
      return a.digest === (b as typeof a).digest
    case 'absent':
      return true
    case 'unknown':
      return false
  }
}

/** Main still has the version the chat started from. With no base, or an unknown one, only an absent path counts as unchanged. */
export function unchangedSince(base: Base | undefined, now: Base): boolean {
  if (base === undefined || base.kind === 'unknown') return now.kind === 'absent'
  return sameBase(base, now)
}
