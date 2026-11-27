import { dlopen, FFIType, ptr } from 'bun:ffi'
import { closeSync, ftruncateSync, openSync, readFileSync, utimesSync, writeSync } from 'node:fs'
import { WorkspaceError } from './errors'

type Libc = {
  flock(fd: number, operation: number): number
  exchange: ((from: string, to: string) => boolean) | undefined
  syncfs: ((fd: number) => boolean) | undefined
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
      syncfs: { args: [FFIType.i32], returns: FFIType.i32 },
      utimensat: { args: [FFIType.i32, FFIType.ptr, FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
    })
    const RENAME_EXCHANGE = 2
    const AT_SYMLINK_NOFOLLOW = 0x100
    libc = {
      flock: (fd, op) => lib.symbols.flock(fd, op),
      exchange: (from, to) => lib.symbols.renameat2(AT_FDCWD, cstr(from), AT_FDCWD, cstr(to), RENAME_EXCHANGE) === 0,
      syncfs: (fd) => lib.symbols.syncfs(fd) === 0,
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
      syncfs: undefined,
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

/** Flushes the whole filesystem holding `fd`; false where unavailable, so the caller fsyncs per file. */
export async function syncFilesystem(fd: number): Promise<boolean> {
  const lib = loadLibc()
  return lib.syncfs ? lib.syncfs(fd) : false
}
