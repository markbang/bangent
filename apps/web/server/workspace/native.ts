import { dlopen, FFIType, ptr, read } from 'bun:ffi'
import { type BigIntStats, closeSync, ftruncateSync, openSync, readFileSync, utimesSync, writeSync } from 'node:fs'
import { constants } from 'node:os'
import { WorkspaceError } from './errors'

type Libc = {
  flock(fd: number, operation: number): number
  exchange: ((from: string, to: string) => boolean) | undefined
  utimensat: (path: string, times: BigInt64Array) => boolean
}

let libc: Libc | undefined

const AT_FDCWD = -100

function loadLibc(): Libc {
  if (libc) return libc
  const cstr = (value: string) => ptr(Buffer.from(`${value}\0`))
  if (process.platform === 'linux') {
    const lib = dlopen('libc.so.6', {
      flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
      renameat2: { args: [FFIType.i32, FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
      utimensat: { args: [FFIType.i32, FFIType.ptr, FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
    })
    const RENAME_EXCHANGE = 2
    const AT_SYMLINK_NOFOLLOW = 0x100
    libc = {
      flock: (fd, op) => lib.symbols.flock(fd, op),
      exchange: (from, to) => lib.symbols.renameat2(AT_FDCWD, cstr(from), AT_FDCWD, cstr(to), RENAME_EXCHANGE) === 0,
      utimensat: (path, times) => lib.symbols.utimensat(AT_FDCWD, cstr(path), ptr(times), AT_SYMLINK_NOFOLLOW) === 0,
    }
  } else if (process.platform === 'darwin') {
    const lib = dlopen('/usr/lib/libSystem.B.dylib', {
      flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
      renamex_np: { args: [FFIType.ptr, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
      utimensat: { args: [FFIType.i32, FFIType.ptr, FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
    })
    const RENAME_SWAP = 2
    const AT_SYMLINK_NOFOLLOW = 0x20
    libc = {
      flock: (fd, op) => lib.symbols.flock(fd, op),
      exchange: (from, to) => lib.symbols.renamex_np(cstr(from), cstr(to), RENAME_SWAP) === 0,
      utimensat: (path, times) => lib.symbols.utimensat(AT_FDCWD, cstr(path), ptr(times), AT_SYMLINK_NOFOLLOW) === 0,
    }
  } else {
    throw new WorkspaceError('unsupported_platform', `the workspace runtime lock is implemented for Linux and macOS; ${process.platform} is not supported in v0`)
  }
  return libc
}

const LOCK_EX = 2
const LOCK_NB = 4

export type RuntimeLock = { release(): void }

/** Exclusive, non-blocking lock on `path`; the kernel drops it when the process dies. */
export async function acquireRuntimeLock(path: string): Promise<RuntimeLock> {
  const lib = loadLibc()
  const fd = openSync(path, 'a+', 0o600)
  if (lib.flock(fd, LOCK_EX | LOCK_NB) !== 0) {
    closeSync(fd)
    const pid = readFileSync(path, 'utf8').trim() || 'unknown'
    throw new WorkspaceError('runtime_busy', `runtime already running (pid ${pid}) on ${path}`)
  }
  ftruncateSync(fd, 0)
  writeSync(fd, `${process.pid}\n`)
  let released = false
  return {
    release() {
      if (released) return
      released = true
      closeSync(fd)
    },
  }
}

/** Atomically swaps two directory entries; false where the platform or filesystem cannot. */
export async function exchangePaths(a: string, b: string): Promise<boolean> {
  return exchangeNow(a, b)
}

export function exchangeNow(a: string, b: string): boolean {
  const lib = loadLibc()
  return lib.exchange ? lib.exchange(a, b) : false
}

export async function exchangeSupported(): Promise<boolean> {
  const lib = loadLibc()
  return lib.exchange !== undefined
}

/** Sets atime and mtime to `mtimeNs` with nanosecond precision, without following a symlink. */
export function setTimesNs(path: string, mtimeNs: bigint): void {
  const sec = mtimeNs / 1_000_000_000n
  const nsec = mtimeNs % 1_000_000_000n
  if (loadLibc().utimensat(path, new BigInt64Array([sec, nsec, sec, nsec]))) return
  const seconds = Number(mtimeNs) / 1e9
  utimesSync(path, seconds, seconds)
}

/**
 * The marks an overlay upper directory holds (Linux `Documentation/filesystems/overlayfs.rst`, mounted with `userxattr`): a
 * whiteout, a character device 0/0, hides the lower entry of its name; an opaque directory, `user.overlay.opaque=y`, hides
 * the lower directory's content. An unprivileged process may make both on Linux 5.8 and later.
 */
type Marks = {
  mknodat(path: Buffer, mode: number, dev: bigint): number
  lgetxattr(path: Buffer, name: Buffer, value: Buffer, size: bigint): bigint
  lsetxattr(path: Buffer, name: Buffer, value: Buffer, size: bigint, flags: number): number
  errno(): number
}

let marks: Marks | null | undefined

function loadMarks(): Marks | null {
  if (marks !== undefined) return marks
  if (process.platform !== 'linux') return (marks = null)
  const lib = dlopen('libc.so.6', {
    mknodat: { args: [FFIType.i32, FFIType.ptr, FFIType.u32, FFIType.u64], returns: FFIType.i32 },
    lgetxattr: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.u64], returns: FFIType.i64 },
    lsetxattr: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.u64, FFIType.i32], returns: FFIType.i32 },
    __errno_location: { args: [], returns: FFIType.ptr },
  })
  const s = lib.symbols
  return (marks = {
    mknodat: (path, mode, dev) => s.mknodat(AT_FDCWD, path, mode, dev),
    lgetxattr: (path, name, value, size) => s.lgetxattr(path, name, value, size) as bigint,
    lsetxattr: (path, name, value, size, flags) => s.lsetxattr(path, name, value, size, flags),
    errno: () => read.i32(s.__errno_location()!, 0),
  })
}

const cbuf = (value: string) => Buffer.from(`${value}\0`)
const opaqueName = cbuf('user.overlay.opaque')
const S_IFCHR = 0o020000

function errnoName(errno: number): string {
  return Object.entries(constants.errno).find(([, value]) => value === errno)?.[0] ?? `errno ${errno}`
}

function requireMarks(what: string): Marks {
  const lib = loadMarks()
  if (!lib) throw new WorkspaceError('unsupported_platform', `${what} is an overlay mark, which exists on Linux only`)
  return lib
}

/** A character device 0/0: what overlayfs leaves in its upper directory for a deleted lower entry. */
export function isWhiteout(stat: BigIntStats): boolean {
  return stat.isCharacterDevice() && stat.rdev === 0n
}

/** Mode 0, as overlayfs makes its own. */
export function makeWhiteout(path: string): void {
  const lib = requireMarks(`the whiteout ${path}`)
  if (lib.mknodat(cbuf(path), S_IFCHR, 0n) !== 0) throw new Error(`could not make the whiteout ${path}: ${errnoName(lib.errno())}`)
}

/** False where the platform or file system has no such mark. */
export function isOpaqueDir(path: string): boolean {
  const lib = loadMarks()
  if (!lib) return false
  const value = Buffer.alloc(2)
  return lib.lgetxattr(cbuf(path), opaqueName, value, 2n) === 1n && value[0] === 0x79
}

export function setOpaqueDir(path: string): void {
  const lib = requireMarks(`the opaque directory ${path}`)
  if (lib.lsetxattr(cbuf(path), opaqueName, Buffer.from('y'), 1n, 0) !== 0) throw new Error(`could not mark ${path} opaque: ${errnoName(lib.errno())}`)
}
