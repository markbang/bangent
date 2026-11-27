import { afterEach, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type Executor, ExecutorError, type RunSpec, type Stream } from '../../server/executor'
import { alive, cleanup, groupPids, open, startHelper, tempBase, until } from './helpers'

afterEach(cleanup)

async function setup(options: { graceMs?: number; outputLimitBytes?: number } = {}) {
  const dirs = tempBase()
  const executor = await open({ dataDir: dirs.data, ...options })
  const spec = (argv: string[], extra: Partial<RunSpec> = {}): RunSpec => ({ argv, projectRoot: dirs.project, cwd: '', limits: { timeoutMs: 10_000 }, ...extra })
  return { ...dirs, executor, spec }
}

async function rejection(promise: Promise<unknown>): Promise<ExecutorError> {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(ExecutorError)
    return error as ExecutorError
  }
  throw new Error('expected a rejection')
}

describe('argv', () => {
  test('arguments reach the program verbatim, with no shell interpretation', async () => {
    const { executor, spec, project } = await setup()
    writeFileSync(join(project, 'zz'), '')
    const args = ['a b', '"quoted"', "it's", '$HOME', '*', ';touch pwned', '$(touch pwned)', '`touch pwned`', '| cat', '&& touch pwned', '>out', '\\n', '']
    const run = await executor.start(spec(['printf', '[%s]\\n', ...args]))
    expect(await run.exit).toEqual({ kind: 'exited', code: 0 })
    expect(run.info().stdout.text).toBe(args.map((a) => `[${a}]\n`).join(''))
    expect(existsSync(join(project, 'pwned'))).toBe(false)
    expect(existsSync(join(project, 'out'))).toBe(false)
  })

  test('empty argv, empty executable and unknown commands fail before anything runs', async () => {
    const { executor, spec } = await setup()
    expect((await rejection(executor.start(spec([])))).code).toBe('invalid_argv')
    expect((await rejection(executor.start(spec(['', 'x'])))).code).toBe('invalid_argv')
    expect((await rejection(executor.start(spec(['printf', 'a\0b'])))).code).toBe('invalid_argv')
    const missing = await rejection(executor.start(spec(['bangent-no-such-command'])))
    expect(missing.code).toBe('command_not_found')
    expect(missing.message).toContain('bangent-no-such-command')
  })
})

describe('cwd', () => {
  test("'' is the project root and a relative directory starts inside it", async () => {
    const { executor, spec, project } = await setup()
    mkdirSync(join(project, 'src', 'deep'), { recursive: true })
    symlinkSync('src/deep', join(project, 'inner-link'))
    for (const [cwd, expected] of [['', project], ['src', join(project, 'src')], ['src/deep/..', join(project, 'src')], ['inner-link', join(project, 'src/deep')]]) {
      const run = await executor.start(spec(['pwd', '-P'], { cwd }))
      await run.exit
      expect(run.info().stdout.text).toBe(`${realpathSync(expected!)}\n`)
    }
  })

  test('absolute paths, .. escapes and symlinks leaving the root are rejected and nothing runs', async () => {
    const { executor, spec, project, base } = await setup()
    mkdirSync(join(base, 'outside'))
    symlinkSync(join(base, 'outside'), join(project, 'escape'))
    mkdirSync(join(project, 'src'))
    const marker = join(base, 'ran')
    for (const cwd of ['/', base, '..', '../outside', 'src/../..', 'escape', 'escape/.']) {
      const error = await rejection(executor.start(spec(['touch', marker], { cwd })))
      expect(error.code).toBe('cwd_outside_project')
    }
    await Bun.sleep(100)
    expect(existsSync(marker)).toBe(false)
  })

  test('missing and non-directory cwd fail clearly', async () => {
    const { executor, spec, project } = await setup()
    writeFileSync(join(project, 'file'), '')
    expect((await rejection(executor.start(spec(['true'], { cwd: 'nope' })))).code).toBe('cwd_missing')
    expect((await rejection(executor.start(spec(['true'], { cwd: 'file' })))).code).toBe('cwd_not_directory')
    expect((await rejection(executor.start(spec(['true'], { projectRoot: 'relative' })))).code).toBe('project_root_invalid')
  })
})

describe('environment', () => {
  const readEnv = (text: string) => Object.fromEntries(text.split('\0').filter(Boolean).map((kv) => [kv.slice(0, kv.indexOf('=')), kv.slice(kv.indexOf('=') + 1)]))

  test('inherits the server environment unchanged', async () => {
    const { executor, spec } = await setup()
    process.env.BANGENT_MARKER = 'marker value'
    try {
      const run = await executor.start(spec(['env', '-0']))
      await run.exit
      const expected = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined))
      expect(readEnv(run.info().stdout.text!)).toEqual(expected as Record<string, string>)
    } finally {
      delete process.env.BANGENT_MARKER
    }
  })

  test('an override sets and removes variables and keeps the rest', async () => {
    const { executor, spec } = await setup()
    const run = await executor.start(spec(['env', '-0'], { env: { BANGENT_SET: 'a b', HOME: null } }))
    await run.exit
    const env = readEnv(run.info().stdout.text!)
    expect(env.BANGENT_SET).toBe('a b')
    expect('HOME' in env).toBe(false)
    expect(env.PATH).toBe(process.env.PATH!)
    expect(process.env.HOME).toBeDefined()
    expect((await rejection(executor.start(spec(['true'], { env: { 'A=B': 'x' } })))).code).toBe('invalid_env')
  })
})

describe('streams', () => {
  test('stdout and stderr are separate, as chunks and as lines', async () => {
    const { executor, spec } = await setup()
    const lines: [Stream, string][] = []
    const chunks: Record<Stream, string> = { stdout: '', stderr: '' }
    const run = await executor.start(
      spec(['sh', '-c', 'echo out1; echo err1 >&2; echo out2; printf tail'], {
        onLine: (stream, line) => lines.push([stream, line]),
        onChunk: (stream, data) => (chunks[stream] += new TextDecoder().decode(data)),
      }),
    )
    await run.exit
    expect(lines.filter(([s]) => s === 'stdout').map(([, l]) => l)).toEqual(['out1', 'out2', 'tail'])
    expect(lines.filter(([s]) => s === 'stderr').map(([, l]) => l)).toEqual(['err1'])
    expect(chunks).toEqual({ stdout: 'out1\nout2\ntail', stderr: 'err1\n' })
    expect(run.info().stdout.text).toBe('out1\nout2\ntail')
    expect(run.info().stderr.text).toBe('err1\n')
  })

  test('lines arrive while the process is still running', async () => {
    const { executor, spec } = await setup()
    let firstSeenWhile: string | undefined
    let run: Awaited<ReturnType<typeof executor.start>> | undefined
    run = await executor.start(
      spec(['sh', '-c', 'echo first; sleep 1; echo second'], {
        onLine: (_, line) => {
          if (line === 'first') firstSeenWhile = run?.info().status ?? 'starting'
        },
      }),
    )
    expect(await until(() => firstSeenWhile !== undefined, 900)).toBe(true)
    expect(run.info().status).toBe('running')
    expect(run.info().stdout.text).toBe('first\n')
    await run.exit
    expect(run.info().stdout.text).toBe('first\nsecond\n')
  })

  test('output past the cap is dropped, counted and marked truncated', async () => {
    const { executor, spec } = await setup({ outputLimitBytes: 1024 * 1024 })
    let delivered = 0
    const run = await executor.start(spec(['sh', '-c', 'head -c 10000000 /dev/zero; echo small >&2'], { onChunk: (s, d) => s === 'stdout' && (delivered += d.byteLength) }))
    expect(await run.exit).toEqual({ kind: 'exited', code: 0 })
    const info = run.info()
    expect(info.stdout).toMatchObject({ bytes: 10_000_000, truncated: true })
    expect(info.stdout.text!.length).toBe(1024 * 1024)
    expect(delivered).toBe(1024 * 1024)
    expect(info.stderr).toEqual({ bytes: 6, truncated: false, text: 'small\n' })

    const small = await executor.start(spec(['printf', '0123456789abcdef'], { outputLimitBytes: 10 }))
    await small.exit
    expect(small.info().stdout).toEqual({ bytes: 16, truncated: true, text: '0123456789' })
  })
})

describe('lifecycle', () => {
  test('natural exit code and terminating signal', async () => {
    const { executor, spec } = await setup()
    expect(await (await executor.start(spec(['sh', '-c', 'exit 7']))).exit).toEqual({ kind: 'exited', code: 7 })
    expect(await (await executor.start(spec(['sh', '-c', 'kill -s USR1 $$']))).exit).toEqual({ kind: 'signaled', signal: 'SIGUSR1' })
  })

  test('timeout sends SIGTERM to the group, waits the 2 s grace, then SIGKILL', async () => {
    const { executor, spec } = await setup()
    const lines: string[] = []
    const run = await executor.start(
      spec(['sh', '-c', "trap 'echo got TERM' TERM; sleep 300 & echo $!; while :; do sleep 0.1; done"], {
        limits: { timeoutMs: 300 },
        onLine: (_, line) => lines.push(line),
      }),
    )
    expect(await until(() => lines.length > 0)).toBe(true)
    const grandchild = Number(lines[0])
    expect(alive(grandchild)).toBe(true)
    const exit = await run.exit
    const info = run.info()
    console.log('timeout:', JSON.stringify({ exit, termination: info.termination, stdout: info.stdout.text }))
    expect(exit).toEqual({ kind: 'timeout', code: null, signal: 'SIGKILL' })
    expect(info.termination!.reason).toBe('timeout')
    expect(info.termination!.sigtermAt - info.startedAt).toBeGreaterThanOrEqual(300)
    expect(info.termination!.sigkillAt! - info.termination!.sigtermAt).toBeGreaterThanOrEqual(2000)
    expect(info.termination!.sigkillAt! - info.termination!.sigtermAt).toBeLessThan(2500)
    expect(info.stdout.text).toContain('got TERM')
    expect(alive(grandchild)).toBe(false)
    expect(groupPids(run.pid)).toEqual([])
  })

  test('a timeout that SIGTERM ends needs no SIGKILL', async () => {
    const { executor, spec } = await setup()
    const run = await executor.start(spec(['sleep', '300'], { limits: { timeoutMs: 200 } }))
    expect(await run.exit).toEqual({ kind: 'timeout', code: null, signal: 'SIGTERM' })
    expect(run.info().termination).toMatchObject({ reason: 'timeout', sigkillAt: null })
  })

  test('cancel terminates the whole tree, is idempotent and is distinct from timeout', async () => {
    const { executor, spec } = await setup({ graceMs: 500 })
    const lines: string[] = []
    const run = await executor.start(spec(['sh', '-c', 'sleep 300 & echo $!; wait'], { limits: { timeoutMs: 60_000 }, onLine: (_, l) => lines.push(l) }))
    expect(await until(() => lines.length > 0)).toBe(true)
    const grandchild = Number(lines[0])
    const first = run.cancel()
    const second = run.cancel()
    const exit = await first
    expect(await second).toEqual(exit)
    expect(await run.cancel()).toEqual(exit)
    console.log('cancel:', JSON.stringify({ exit, termination: run.info().termination }))
    expect(exit).toEqual({ kind: 'cancelled', code: null, signal: 'SIGTERM' })
    expect(run.info().termination).toMatchObject({ reason: 'cancel', sigkillAt: null })
    expect(alive(grandchild)).toBe(false)
    expect(groupPids(run.pid)).toEqual([])
  })

  test('cancel escalates to SIGKILL when the tree ignores SIGTERM', async () => {
    const { executor, spec } = await setup({ graceMs: 300 })
    const lines: string[] = []
    const run = await executor.start(spec(['sh', '-c', "trap '' TERM; echo ready; exec sleep 300"], { onLine: (_, l) => lines.push(l) }))
    expect(await until(() => lines.length > 0)).toBe(true)
    const exit = await run.cancel()
    expect(exit).toEqual({ kind: 'cancelled', code: null, signal: 'SIGKILL' })
    const t = run.info().termination!
    expect(t.sigkillAt! - t.sigtermAt).toBeGreaterThanOrEqual(300)
  })

  test('cancel after a natural exit changes nothing', async () => {
    const { executor, spec } = await setup()
    const run = await executor.start(spec(['true']))
    await run.exit
    expect(await run.cancel()).toEqual({ kind: 'exited', code: 0 })
    expect(run.info().termination).toBeNull()
  })

  test('processes left in the group when the leader exits are killed', async () => {
    const { executor, spec } = await setup()
    const lines: string[] = []
    const run = await executor.start(spec(['sh', '-c', 'sleep 300 & echo $!'], { onLine: (_, l) => lines.push(l) }))
    expect(await run.exit).toEqual({ kind: 'exited', code: 0 })
    expect(alive(Number(lines[0]))).toBe(false)
    expect(groupPids(run.pid)).toEqual([])
  })
})

describe('limits', () => {
  test('probe reports rlimits and their hard maxima', async () => {
    const { executor } = await setup()
    const probe = await executor.probe()
    expect(probe).toMatchObject({ kind: 'local', platform: 'linux', graceMs: 2000 })
    expect(probe.limits.cpuSeconds).toMatchObject({ mechanism: 'RLIMIT_CPU' })
    expect(probe.limits.memoryBytes).toMatchObject({ mechanism: 'RLIMIT_AS' })
  })

  test('limits are set on the run and inherited by its children', async () => {
    const { executor, spec } = await setup()
    const run = await executor.start(spec(['sh', '-c', 'cat /proc/self/limits'], { limits: { timeoutMs: 10_000, cpuSeconds: 7, memoryBytes: 512 * 1024 * 1024 } }))
    await run.exit
    expect(run.info().stdout.text).toMatch(/^Max cpu time\s+7\s+8\s+seconds/m)
    // memoryBytes is sampled; RLIMIT_AS is its backstop, 4 × 512 MiB.
    expect(run.info().stdout.text).toMatch(/^Max address space\s+2147483648\s+2147483648\s+bytes/m)
  })

  test('CPU limit ends a busy loop with SIGXCPU', async () => {
    const { executor, spec } = await setup()
    const run = await executor.start(spec(['sh', '-c', 'while :; do :; done'], { limits: { timeoutMs: 20_000, cpuSeconds: 1 } }))
    expect(await run.exit).toEqual({ kind: 'limit', limit: 'cpuSeconds', signal: 'SIGXCPU' })
    expect(Date.now() - run.info().startedAt).toBeLessThan(10_000)
  })

  test('the RLIMIT_AS backstop of a memory limit makes an allocation above it fail inside the program, not attributed to the limit', async () => {
    const { executor, spec } = await setup()
    const argv = ['dd', 'if=/dev/zero', 'of=/dev/null', 'bs=1200M', 'count=1']
    const limited = await executor.start(spec(argv, { limits: { timeoutMs: 20_000, memoryBytes: 64 * 1024 * 1024 } }))
    expect((await limited.exit).kind).toBe('exited')
    expect((await limited.exit as { code: number }).code).not.toBe(0)
    expect(limited.info().stderr.text).toContain('memory exhausted')
    expect(await (await executor.start(spec(argv))).exit).toEqual({ kind: 'exited', code: 0 })
  })

  test('invalid limits are rejected', async () => {
    const { executor, spec } = await setup()
    for (const limits of [{ timeoutMs: -1 }, { timeoutMs: 1.5 }, { timeoutMs: 0, cpuSeconds: 0 }, { timeoutMs: 0, memoryBytes: -5 }]) {
      expect((await rejection(executor.start(spec(['true'], { limits })))).code).toBe('invalid_limits')
    }
  })

  test('a limit above the hard limit fails the start, names the limit and runs nothing', async () => {
    const { project, data } = tempBase()
    const proc = Bun.spawn([process.execPath, join(import.meta.dir, 'limit-child.ts'), JSON.stringify({ data, project, cpuHard: 1000, asHard: 256 * 1024 ** 3 })], { stdout: 'pipe', stderr: 'inherit' })
    expect(await proc.exited).toBe(0)
    const result = JSON.parse(await new Response(proc.stdout as ReadableStream).text())
    expect(result.probe.limits).toEqual({ cpuSeconds: { mechanism: 'RLIMIT_CPU', max: 1000 }, memoryBytes: { mechanism: 'RLIMIT_AS', max: 256 * 1024 ** 3 } })
    expect(result.cpu).toMatchObject({ code: 'limit_unavailable', ran: false })
    expect(result.cpu.message).toContain('cpuSeconds=2000')
    expect(result.cpu.message).toContain('needs a hard RLIMIT_CPU of 2001 s')
    expect(result.cpuAtHard).toMatchObject({ code: 'limit_unavailable', ran: false })
    expect(result.memory).toMatchObject({ code: 'limit_unavailable', ran: false })
    expect(result.memory.message).toContain('memoryBytes=')
    expect(result.within).toEqual({ kind: 'exited', code: 0 })
  })
})

describe('limits that prlimit cannot apply', () => {
  const stubs = {
    failing: '#!/bin/sh\necho "prlimit: failed to set the CPU time resource limit: Operation not permitted" >&2\nexit 1\n',
    dropping: '#!/bin/sh\nwhile [ "$1" != -- ]; do shift; done\nshift\nexec "$@"\n',
    'cpu-only': '#!/bin/sh\ncpu=\nwhile [ "$1" != -- ]; do case $1 in --cpu=*) cpu=$1 ;; esac; shift; done\nshift\nexec /usr/bin/prlimit $cpu -- "$@"\n',
  }

  async function withStub(kind: keyof typeof stubs) {
    const dirs = tempBase()
    const bin = join(dirs.base, 'bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'prlimit'), stubs[kind])
    chmodSync(join(bin, 'prlimit'), 0o755)
    const path = process.env.PATH
    process.env.PATH = `${bin}:${path}`
    try {
      return { ...dirs, executor: await open({ dataDir: dirs.data }) }
    } finally {
      process.env.PATH = path
    }
  }

  const processesWith = (token: string) =>
    readdirSync('/proc').filter((name) => {
      if (!/^\d+$/.test(name)) return false
      try {
        return readFileSync(`/proc/${name}/cmdline`, 'utf8').includes(token)
      } catch {
        return false
      }
    })

  const cases: [keyof typeof stubs, { cpuSeconds?: number; memoryBytes?: number }, string[], string[]][] = [
    ['failing', { cpuSeconds: 5 }, ['cpuSeconds'], []],
    ['failing', { memoryBytes: 1024 ** 3 }, ['memoryBytes'], []],
    ['dropping', { cpuSeconds: 5 }, ['cpuSeconds'], []],
    ['dropping', { cpuSeconds: 5, memoryBytes: 1024 ** 3 }, ['cpuSeconds', 'memoryBytes'], []],
    ['cpu-only', { cpuSeconds: 5, memoryBytes: 1024 ** 3 }, ['memoryBytes'], ['cpuSeconds:']],
  ]
  for (const [kind, limits, named, notNamed] of cases) {
    test(`${kind} prlimit, ${Object.keys(limits).join(' + ')}: the start fails with limit_unavailable and leaves no process`, async () => {
      const { executor, project } = await withStub(kind)
      const token = `bangent-gate-${crypto.randomUUID()}`
      const marker = join(project, token)
      const error = await rejection(executor.start({ argv: ['touch', marker], projectRoot: project, cwd: '', limits: { timeoutMs: 10_000, ...limits } }))
      console.log(`limit-gate (${kind}):`, error.message)
      expect(error.code).toBe('limit_unavailable')
      for (const name of named) expect(error.message).toContain(name)
      for (const name of notNamed) expect(error.message).not.toContain(name)
      await Bun.sleep(200)
      expect(existsSync(marker)).toBe(false)
      expect(processesWith(token)).toEqual([])

      const after = await executor.start({ argv: ['true'], projectRoot: project, cwd: '', limits: { timeoutMs: 10_000 } })
      expect(await after.exit).toEqual({ kind: 'exited', code: 0 })
    })
  }
})

describe('observation and restart', () => {
  test('a run can be queried while running and after exit, and the record survives a reopen', async () => {
    const { executor, spec, data } = await setup()
    const run = await executor.start(spec(['sh', '-c', 'echo hi; echo oops >&2; sleep 0.3; exit 3']))
    const live = executor.get(run.id)!
    expect(live).toMatchObject({ id: run.id, status: 'running', pid: run.pid, endedAt: null, exit: null, termination: null })
    expect(live.pid).toBeGreaterThan(0)
    await run.exit
    const done = executor.get(run.id)!
    expect(done).toMatchObject({ status: 'ended', exit: { kind: 'exited', code: 3 }, stdout: { bytes: 3, truncated: false, text: 'hi\n' }, stderr: { text: 'oops\n' } })
    expect(done.endedAt! - done.startedAt).toBeGreaterThanOrEqual(300)
    expect(executor.get('no-such-run')).toBeUndefined()

    await executor.close()
    const reopened = await open({ dataDir: data })
    expect(reopened.startup.interrupted).toEqual([])
    expect(reopened.get(run.id)).toEqual({ ...done, stdout: { ...done.stdout, text: null }, stderr: { ...done.stderr, text: null } })
  })

  test('close terminates running groups and records them closed', async () => {
    const { executor, spec, data } = await setup({ graceMs: 300 })
    const run = await executor.start(spec(['sleep', '300'], { limits: { timeoutMs: 0 } }))
    await executor.close()
    expect(await run.exit).toEqual({ kind: 'closed', code: null, signal: 'SIGTERM' })
    expect(groupPids(run.pid)).toEqual([])
    expect((await rejection(executor.start(spec(['true'])))).code).toBe('executor_closed')
    const reopened = await open({ dataDir: data })
    expect(reopened.get(run.id)).toMatchObject({ status: 'ended', exit: { kind: 'closed' }, termination: { reason: 'close' } })
  })

  test('one executor per data directory', async () => {
    const { data } = await setup()
    expect((await rejection(open({ dataDir: data }))).code).toBe('runtime_busy')
  })
})

describe('parent death', () => {
  test('SIGKILL of the runtime leaves no process of the run, and a reopen marks it interrupted', async () => {
    const { project, data } = tempBase()
    const { proc, report } = await startHelper('child.ts', { data, project })
    expect(alive(report.pid)).toBe(true)
    expect(alive(report.grandchild)).toBe(true)
    expect(groupPids(report.pid).sort()).toEqual([report.pid, report.grandchild].sort())
    proc.kill('SIGKILL')
    await proc.exited
    expect(await until(() => groupPids(report.pid).length === 0)).toBe(true)
    const pgrep = Bun.spawnSync(['pgrep', '-g', String(report.pid)])
    console.log('parent-death:', JSON.stringify({ ...report, helperSignal: proc.signalCode, pgrepExit: pgrep.exitCode, pgrepOut: pgrep.stdout.toString() }))
    expect(pgrep.exitCode).toBe(1)
    expect(alive(report.grandchild)).toBe(false)

    const executor: Executor = await open({ dataDir: data })
    expect(executor.startup.interrupted).toEqual([{ id: report.id, groupKilled: false }])
    expect(executor.get(report.id)).toMatchObject({ status: 'ended', exit: { kind: 'interrupted', groupKilled: false }, stdout: { text: null } })
  })

  test('a reopen kills a surviving group of an unfinished run before marking it interrupted', async () => {
    const { project, data } = tempBase()
    const { proc, report } = await startHelper('child.ts', { data, project, killWatchdog: true })
    expect(report.watchdog).toBeGreaterThan(0)
    proc.kill('SIGKILL')
    await proc.exited
    expect(await until(() => !alive(report.pid))).toBe(true)
    await Bun.sleep(300)
    expect(alive(report.grandchild)).toBe(true)

    const executor = await open({ dataDir: data })
    expect(executor.startup.interrupted).toEqual([{ id: report.id, groupKilled: true }])
    expect(alive(report.grandchild)).toBe(false)
    expect(groupPids(report.pid)).toEqual([])
    expect(executor.get(report.id)!.status).toBe('ended')
  })
})
