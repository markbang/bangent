import { randomUUID } from 'node:crypto'
import { closeSync, constants, fchmodSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readSync, renameSync, type Stats, statSync, unlinkSync, writeSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { errnoOf } from '../executor/errors'
import { BridgeError, describe } from './errors'

type Target = { path: string; abs: string; dir: string; existing: Stats | null }

/**
 * Resolves a workspace-relative path one component at a time with `lstat`, so no symbolic link anywhere in it is followed.
 * For a write, missing parent directories are created as the walk reaches them, never through a link.
 */
function resolveTarget(root: string, path: unknown, intent: 'read' | 'write'): Target {
  if (typeof path !== 'string' || path === '') throw new BridgeError('path_invalid', 'path must be a non-empty string relative to the workspace root')
  if (path.includes('\0')) throw new BridgeError('path_invalid', 'path contains a NUL byte')
  if (isAbsolute(path)) throw new BridgeError('path_absolute', `path ${path} is absolute; use a path relative to the workspace root`)
  const segments = path.split('/')
  if (segments.includes('..')) throw new BridgeError('path_escape', `path ${path} has a '..' segment; paths must stay inside the workspace root`)
  const parts = segments.filter((s) => s !== '' && s !== '.')
  if (parts.length === 0) throw new BridgeError('path_invalid', `path ${path} names the workspace root, not a file`)
  const rel = parts.join('/')
  if (intent === 'write' && parts.includes('.git')) throw new BridgeError('path_protected', `path ${rel} is inside .git, which tools do not write`)

  let dir = root
  for (let i = 0; i < parts.length - 1; i++) {
    const next = join(dir, parts[i]!)
    const at = parts.slice(0, i + 1).join('/')
    let stats = lstatOrNull(next)
    if (!stats) {
      if (intent === 'read') throw new BridgeError('file_not_found', `${rel} does not exist: no directory ${at}`)
      try {
        mkdirSync(next)
      } catch (error) {
        if (errnoOf(error) !== 'EEXIST') throw new BridgeError('io_failed', `could not create directory ${at}: ${describe(error)}`)
      }
      stats = lstatSync(next)
    }
    if (stats.isSymbolicLink()) throw new BridgeError('path_symlink_dir', `path ${rel} goes through ${at}, a symbolic link to a directory; links are not followed`)
    if (!stats.isDirectory()) throw new BridgeError('not_a_directory', `path ${rel} goes through ${at}, which is not a directory`)
    dir = next
  }

  const abs = join(dir, parts.at(-1)!)
  const existing = lstatOrNull(abs)
  if (existing?.isSymbolicLink()) {
    const kind = targetIsDirectory(abs) ? 'path_symlink_dir' : 'path_symlink_file'
    throw new BridgeError(kind, `${rel} is a symbolic link${kind === 'path_symlink_dir' ? ' to a directory' : ''}; links are not followed`)
  }
  if (existing && !existing.isFile()) throw new BridgeError('not_a_file', `${rel} is not a regular file`)
  if (!existing && intent === 'read') throw new BridgeError('file_not_found', `${rel} does not exist`)
  return { path: rel, abs, dir, existing }
}

function lstatOrNull(path: string): Stats | null {
  try {
    return lstatSync(path)
  } catch (error) {
    if (errnoOf(error) === 'ENOENT') return null
    throw new BridgeError('io_failed', `could not inspect ${path}: ${describe(error)}`)
  }
}

function targetIsDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function tooLarge(path: string, bytes: number, limit: number): BridgeError {
  return new BridgeError('file_too_large', `${path} is ${bytes} bytes, over the ${limit}-byte file limit`, { limitBytes: limit })
}

function readTarget(target: Target, limit: number): Buffer {
  let fd: number
  try {
    fd = openSync(target.abs, constants.O_RDONLY | constants.O_NOFOLLOW)
  } catch (error) {
    if (errnoOf(error) === 'ELOOP') throw new BridgeError('path_symlink_file', `${target.path} is a symbolic link; links are not followed`)
    throw new BridgeError('io_failed', `could not open ${target.path}: ${describe(error)}`)
  }
  try {
    const size = fstatSync(fd).size
    if (size > limit) throw tooLarge(target.path, size, limit)
    const buffer = Buffer.alloc(limit + 1)
    let length = 0
    for (let n; length <= limit && (n = readSync(fd, buffer, length, buffer.length - length, null)) > 0; ) length += n
    if (length > limit) throw tooLarge(target.path, length, limit)
    return buffer.subarray(0, length)
  } catch (error) {
    if (error instanceof BridgeError) throw error
    throw new BridgeError('io_failed', `could not read ${target.path}: ${describe(error)}`)
  } finally {
    closeSync(fd)
  }
}

/** Writes a temporary file beside the target, fsyncs it, renames it over the target and fsyncs the directory; the temporary file never outlives a failure. */
function replaceAtomically(target: Target, data: Buffer): void {
  const temp = join(target.dir, `.bangent-${randomUUID()}.tmp`)
  let fd: number | null = null
  try {
    fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o666)
    if (target.existing) fchmodSync(fd, target.existing.mode & 0o7777)
    for (let offset = 0; offset < data.length; ) offset += writeSync(fd, data, offset)
    fsyncSync(fd)
    closeSync(fd)
    fd = null
    renameSync(temp, target.abs)
  } catch (error) {
    if (fd !== null) closeSync(fd)
    try {
      unlinkSync(temp)
    } catch {}
    throw new BridgeError('io_failed', `could not write ${target.path}: ${describe(error)}`)
  }
  const dirFd = openSync(target.dir, constants.O_RDONLY)
  try {
    fsyncSync(dirFd)
  } finally {
    closeSync(dirFd)
  }
}

export function readFile(root: string, path: unknown, limit: number): { path: string; content: string; bytes: number } {
  const target = resolveTarget(root, path, 'read')
  const data = readTarget(target, limit)
  return { path: target.path, content: data.toString('utf8'), bytes: data.length }
}

export function writeFile(root: string, path: unknown, content: unknown, limit: number): { path: string; bytes: number } {
  if (typeof content !== 'string') throw new BridgeError('invalid_request', 'write.args.content must be a string')
  const data = Buffer.from(content, 'utf8')
  if (data.length > limit) throw tooLarge(typeof path === 'string' ? path : 'content', data.length, limit)
  const target = resolveTarget(root, path, 'write')
  replaceAtomically(target, data)
  return { path: target.path, bytes: data.length }
}

/** Replaces the one occurrence of `oldText`; none or several is an error, so an edit never lands somewhere unintended. */
export function editFile(root: string, path: unknown, oldText: unknown, newText: unknown, limit: number): { path: string; bytes: number } {
  if (typeof oldText !== 'string' || oldText === '') throw new BridgeError('invalid_request', 'edit.args.oldText must be a non-empty string')
  if (typeof newText !== 'string') throw new BridgeError('invalid_request', 'edit.args.newText must be a string')
  const readable = resolveTarget(root, path, 'read')
  const target = resolveTarget(root, path, 'write')
  const content = readTarget(readable, limit).toString('utf8')
  const at = content.indexOf(oldText)
  if (at === -1) throw new BridgeError('edit_no_match', `oldText does not occur in ${target.path}`)
  let count = 1
  for (let i = content.indexOf(oldText, at + 1); i !== -1; i = content.indexOf(oldText, i + 1)) count++
  if (count > 1) throw new BridgeError('edit_ambiguous', `oldText occurs ${count} times in ${target.path}; include more context so it matches once`)
  const data = Buffer.from(content.slice(0, at) + newText + content.slice(at + oldText.length), 'utf8')
  if (data.length > limit) throw tooLarge(target.path, data.length, limit)
  replaceAtomically(target, data)
  return { path: target.path, bytes: data.length }
}
