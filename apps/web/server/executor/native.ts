import { dlopen, FFIType } from 'bun:ffi'
import { closeSync, ftruncateSync, openSync, readdirSync, readFileSync, writeSync } from 'node:fs'
import { errnoOf, ExecutorError } from './errors'

let flockFn: ((fd: number, op: number) => number) | undefined

function flock(fd: number, op: number): number {
  if (!flockFn) {
    const lib = dlopen('libc.so.6', { flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 } })
    flockFn = (f, o) => lib.symbols.flock(f, o)
  }
  return flockFn(fd, op)
}

export type Lock = { release(): void }

/** Exclusive, non-blocking lock on `path`; the kernel drops it when the process dies. */
export function acquireLock(path: string): Lock {
  const LOCK_EX = 2
  const LOCK_NB = 4
  const LOCK_UN = 8
  const fd = openSync(path, 'a+')
  if (flock(fd, LOCK_EX | LOCK_NB) !== 0) {
    const pid = readFileSync(path, 'utf8').trim() || 'unknown'
    closeSync(fd)
    throw new ExecutorError('runtime_busy', `an executor already runs on ${path} (pid ${pid}); one runtime process per data directory`)
  }
  ftruncateSync(fd, 0)
  writeSync(fd, `${process.pid}\n`)
  return {
    release() {
      flock(fd, LOCK_UN)
      closeSync(fd)
    },
  }
}

export type ProcStat = { pid: number; state: string; pgrp: number; session: number; startTicks: number }

export function procStat(pid: number): ProcStat | undefined {
  let raw: string
  try {
    raw = readFileSync(`/proc/${pid}/stat`, 'utf8')
  } catch {
    return undefined
  }
  const fields = raw.slice(raw.lastIndexOf(')') + 2).split(' ')
  return { pid, state: fields[0]!, pgrp: Number(fields[2]), session: Number(fields[3]), startTicks: Number(fields[19]) }
}

/** Live (non-zombie) processes whose process group is `pgid`. */
export function groupMembers(pgid: number): ProcStat[] {
  const members: ProcStat[] = []
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue
    const stat = procStat(Number(name))
    if (stat && stat.pgrp === pgid && stat.state !== 'Z' && stat.state !== 'X') members.push(stat)
  }
  return members
}

/** Hard limits this process passes on to its children; `null` is unlimited. */
export function hardLimits(): { cpuSeconds: number | null; memoryBytes: number | null } {
  const text = readFileSync('/proc/self/limits', 'utf8')
  const hard = (label: string) => {
    const match = text.match(new RegExp(`^${label}\\s+\\S+\\s+(\\S+)`, 'm'))
    if (!match) throw new ExecutorError('executor_unavailable', `cannot read "${label}" from /proc/self/limits`)
    return match[1] === 'unlimited' ? null : Number(match[1])
  }
  return { cpuSeconds: hard('Max cpu time'), memoryBytes: hard('Max address space') }
}

export type ProcLimit = { soft: number | null; hard: number | null }

/** The CPU and address-space limits a process actually runs under, or `undefined` if it is gone. */
export function procLimits(pid: number): { cpuSeconds: ProcLimit; memoryBytes: ProcLimit } | undefined {
  let text: string
  try {
    text = readFileSync(`/proc/${pid}/limits`, 'utf8')
  } catch {
    return undefined
  }
  const read = (label: string): ProcLimit => {
    const match = text.match(new RegExp(`^${label}\\s+(\\S+)\\s+(\\S+)`, 'm'))
    const value = (v: string | undefined) => (v === undefined || v === 'unlimited' ? null : Number(v))
    return { soft: value(match?.[1]), hard: value(match?.[2]) }
  }
  return { cpuSeconds: read('Max cpu time'), memoryBytes: read('Max address space') }
}

export type GroupRss = { ok: true; bytes: number; members: number } | { ok: false; error: string }

const gone = new Set(['ENOENT', 'ESRCH'])

/**
 * Sums `VmRSS` over the live members of process group `pgid`, found by scanning every process under `root`.
 * A process that exits mid-scan is skipped; any other read failure fails the sample, since an unreadable process may belong to the group.
 */
export function groupRss(pgid: number, root = '/proc'): GroupRss {
  let names: string[]
  try {
    names = readdirSync(root)
  } catch (error) {
    return { ok: false, error: `cannot list ${root}: ${(error as Error).message}` }
  }
  let bytes = 0
  let members = 0
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue
    let stat: string
    let status: string
    try {
      stat = readFileSync(`${root}/${name}/stat`, 'utf8')
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
      if (Number(fields[2]) !== pgid || fields[0] === 'Z' || fields[0] === 'X') continue
      status = readFileSync(`${root}/${name}/status`, 'utf8')
    } catch (error) {
      if (gone.has(errnoOf(error) ?? '')) continue
      return { ok: false, error: `cannot read ${root}/${name}: ${(error as Error).message}` }
    }
    const rss = status.match(/^VmRSS:\s+(\d+) kB/m)
    members++
    if (rss) bytes += Number(rss[1]) * 1024
  }
  return { ok: true, bytes, members }
}
