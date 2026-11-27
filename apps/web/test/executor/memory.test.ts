import { afterEach, describe, expect, test } from 'bun:test'
import { chmodSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { ExecutorError, type ExecutorOptions, type Limits, type RunSpec } from '../../server/executor'
import { cleanup, groupPids, open, tempBase } from './helpers'

afterEach(cleanup)

const MiB = 1024 * 1024
const evidence = (name: string, data: unknown) => console.log(`memory-${name}:`, JSON.stringify(data))

/** A python process that writes `mib` MiB, so it is resident, then holds it for `seconds`. */
const hold = (mib: number, seconds: number) => ['python3', '-c', `import time\nb = b'\\x01' * (${mib} << 20)\ntime.sleep(${seconds})`]

async function setup(options: Partial<ExecutorOptions> = {}) {
  const dirs = tempBase()
  const executor = await open({ dataDir: dirs.data, graceMs: 200, ...options })
  const spec = (argv: string[], limits: Partial<Limits>): RunSpec => ({ argv, projectRoot: dirs.project, cwd: '', limits: { timeoutMs: 20_000, ...limits } })
  return { ...dirs, executor, spec }
}

describe('memory limit watchdog', () => {
  test('one process at 2x the limit is terminated: exit limit/memoryBytes, termination names the sample, no process left', async () => {
    const { executor, spec } = await setup()
    const run = await executor.start(spec(hold(128, 30), { memoryBytes: 64 * MiB, memorySampleMs: 50 }))
    const exit = await run.exit
    const info = run.info()
    expect(exit).toEqual({ kind: 'limit', limit: 'memoryBytes', signal: 'SIGTERM' })
    expect(info.termination).toMatchObject({ reason: 'memory-limit', memory: { limitBytes: 64 * MiB, members: 1 } })
    expect(info.termination!.memory!.rssBytes).toBeGreaterThan(64 * MiB)
    expect(info.memory).toMatchObject({ limitBytes: 64 * MiB, backstopBytes: 64 * MiB + 1024 ** 3, sampleMs: 50 })
    expect(groupPids(run.pid)).toEqual([])
    expect(executor.get(run.id)!.exit).toEqual(exit)
    evidence('2x', { exit, termination: info.termination, memory: info.memory, elapsedMs: info.endedAt! - info.startedAt, groupLeft: groupPids(run.pid).length })
  })

  test('the limit is on the whole group: two children at 0.7x each are terminated together', async () => {
    const { executor, spec } = await setup()
    const child = hold(80, 30).map((a) => `'${a.replaceAll("'", `'"'"'`)}'`).join(' ')
    const run = await executor.start(spec(['sh', '-c', `${child} & ${child} & wait`], { memoryBytes: 128 * MiB, memorySampleMs: 50 }))
    const exit = await run.exit
    const termination = run.info().termination!
    expect(exit.kind).toBe('limit')
    expect(exit).toMatchObject({ limit: 'memoryBytes' })
    expect(termination.reason).toBe('memory-limit')
    expect(termination.memory!.members).toBe(3)
    expect(termination.memory!.rssBytes).toBeGreaterThan(128 * MiB)
    expect(groupPids(run.pid)).toEqual([])
    evidence('group', { exit, termination, groupLeft: groupPids(run.pid).length })
  })

  test('a process at 0.8x the limit completes normally while sampled; sampling stops when it ends', async () => {
    const { executor, spec } = await setup()
    const run = await executor.start(spec(hold(92, 1.5), { memoryBytes: 128 * MiB, memorySampleMs: 50 }))
    const exit = await run.exit
    const memory = run.info().memory!
    expect(exit).toEqual({ kind: 'exited', code: 0 })
    expect(run.info().termination).toBeNull()
    expect(memory.peakRssBytes).toBeGreaterThan(0.7 * 128 * MiB)
    expect(memory.peakRssBytes).toBeLessThan(128 * MiB)
    expect(memory.samples).toBeGreaterThan(10)
    await Bun.sleep(300)
    expect(run.info().memory!.samples).toBe(memory.samples)
    evidence('0.8x', { exit, memory, ratio: +(memory.peakRssBytes / (128 * MiB)).toFixed(2) })
  })

  test('timeout and memory limit are not confused: whichever fires first is reported', async () => {
    const { executor, spec } = await setup()
    const timedOut = await executor.start(spec(hold(8, 30), { memoryBytes: 128 * MiB, memorySampleMs: 50, timeoutMs: 400 }))
    const overLimit = await executor.start(spec(hold(256, 30), { memoryBytes: 128 * MiB, memorySampleMs: 50, timeoutMs: 20_000 }))
    const [timeoutExit, limitExit] = await Promise.all([timedOut.exit, overLimit.exit])
    expect(timeoutExit).toMatchObject({ kind: 'timeout', signal: 'SIGTERM' })
    expect(timedOut.info().termination!.reason).toBe('timeout')
    expect(limitExit).toEqual({ kind: 'limit', limit: 'memoryBytes', signal: 'SIGTERM' })
    expect(overLimit.info().termination!.reason).toBe('memory-limit')
    expect(groupPids(timedOut.pid)).toEqual([])
    expect(groupPids(overLimit.pid)).toEqual([])
    evidence('timeout-vs-limit', { timeout: { exit: timeoutExit, reason: timedOut.info().termination!.reason }, limit: { exit: limitExit, reason: overLimit.info().termination!.reason } })
  })

  test('an allocation the RLIMIT_AS backstop refuses fails inside the program and is not attributed to the limit', async () => {
    const { executor, spec } = await setup()
    const run = await executor.start(spec(['python3', '-c', 'b = bytearray(2 << 30)'], { memoryBytes: 64 * MiB }))
    const exit = await run.exit
    expect(exit).toEqual({ kind: 'exited', code: 1 })
    expect(run.info().termination).toBeNull()
    expect(run.info().stderr.text).toContain('MemoryError')
    evidence('backstop', { exit, stderr: run.info().stderr.text!.trim().split('\n').at(-1), backstopBytes: run.info().memory!.backstopBytes })
  })

  test('a sampler that cannot read process state stops the group with limit-unavailable; an exit before the first sample wins', async () => {
    const { base } = tempBase()
    const unreadable = join(base, 'proc-unreadable')
    const empty = join(base, 'proc-empty')
    mkdirSync(unreadable)
    mkdirSync(empty)
    chmodSync(unreadable, 0o000)
    try {
      const denied = await setup({ procRoot: unreadable })
      const run = await denied.executor.start(denied.spec(['sleep', '30'], { memoryBytes: 64 * MiB, memorySampleMs: 50 }))
      const exit = await run.exit
      expect(exit).toMatchObject({ kind: 'limit-unavailable', limit: 'memoryBytes', signal: 'SIGTERM', code: null })
      const reason = (exit as { reason: string }).reason
      expect(reason).toStartWith(`memoryBytes=${64 * MiB}: the memory sampler failed: cannot list ${unreadable}: EACCES`)
      expect(run.info().termination).toMatchObject({ reason: 'limit-unavailable', error: reason })
      expect(groupPids(run.pid)).toEqual([])

      const quick = await denied.executor.start(denied.spec(['true'], { memoryBytes: 64 * MiB, memorySampleMs: 1000 }))
      expect(await quick.exit).toEqual({ kind: 'exited', code: 0 })

      const vanished = await setup({ procRoot: empty })
      const blind = await vanished.executor.start(vanished.spec(['sleep', '30'], { memoryBytes: 64 * MiB, memorySampleMs: 50 }))
      const blindExit = await blind.exit
      expect(blindExit).toMatchObject({ kind: 'limit-unavailable', limit: 'memoryBytes', signal: 'SIGTERM' })
      expect((blindExit as { reason: string }).reason).toBe(`memoryBytes=${64 * MiB}: process group ${blind.pid} has no live member under ${empty}, but its leader has not exited`)
      expect(groupPids(blind.pid)).toEqual([])
      evidence('sampler-failure', { denied: { exit, groupLeft: groupPids(run.pid).length }, exitedFirst: quick.info().exit, vanished: { exit: blindExit, groupLeft: groupPids(blind.pid).length } })
    } finally {
      chmodSync(unreadable, 0o700)
    }
  })

  test('invalid memorySampleMs is invalid_limits and nothing starts', async () => {
    const { executor, spec } = await setup()
    const codes = []
    for (const limits of [{ memoryBytes: MiB, memorySampleMs: 0 }, { memoryBytes: MiB, memorySampleMs: 1.5 }, { memorySampleMs: 100 }]) {
      const error = await executor.start(spec(['true'], limits)).then(
        () => null,
        (e: ExecutorError) => e,
      )
      expect(error).toBeInstanceOf(ExecutorError)
      expect(error!.code).toBe('invalid_limits')
      codes.push(error!.message)
    }
    expect(codes[2]).toBe('invalid_limits: limits.memorySampleMs needs limits.memoryBytes')
  })
})
