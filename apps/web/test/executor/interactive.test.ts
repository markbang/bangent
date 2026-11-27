import { Database } from 'bun:sqlite'
import { afterAll, afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { RunSpec } from '../../server/executor'
import { cleanup, groupPids, open, tempBase, until } from './helpers'

afterEach(cleanup)

const evidence: { rounds: string[]; idleExit: unknown; protocolBytes: number; protocolMessages: number; overLimit: unknown } = {
  rounds: [],
  idleExit: null,
  protocolBytes: 0,
  protocolMessages: 0,
  overLimit: null,
}
afterAll(() => console.log('interactive:', JSON.stringify(evidence)))

async function setup(options: { graceMs?: number } = {}) {
  const dirs = tempBase()
  const executor = await open({ dataDir: dirs.data, ...options })
  const spec = (script: string, extra: Partial<RunSpec> = {}): RunSpec => ({ argv: ['sh', '-c', script], projectRoot: dirs.project, cwd: '', limits: { timeoutMs: 10_000 }, ...extra })
  return { ...dirs, executor, spec }
}

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes)

describe('stdin', () => {
  test('two rounds of input and reply, then end of input lets the process exit normally', async () => {
    const { executor, spec } = await setup()
    const lines: string[] = []
    const run = await executor.start(spec('while read -r line; do echo "reply:$line"; done; echo bye', { stdin: 'pipe', onLine: (_s, line) => lines.push(line) }))
    expect(run.stdin).not.toBeNull()
    run.stdin!.write('one\n')
    expect(await until(() => lines.length === 1)).toBe(true)
    run.stdin!.write('two\n')
    expect(await until(() => lines.length === 2)).toBe(true)
    expect(run.info().status).toBe('running')
    run.stdin!.end()
    expect(await run.exit).toEqual({ kind: 'exited', code: 0 })
    expect(lines).toEqual(['reply:one', 'reply:two', 'bye'])
    expect(run.info().termination).toBeNull()
    evidence.rounds = lines.slice(0, 2)
  })

  test('end of input is not termination: a process that ignores EOF keeps running until cancelled', async () => {
    const { executor, spec } = await setup({ graceMs: 200 })
    const run = await executor.start(spec('exec sleep 30', { stdin: 'pipe' }))
    run.stdin!.end()
    await Bun.sleep(300)
    expect(run.info()).toMatchObject({ status: 'running', termination: null })
    expect((await run.cancel()).kind).toBe('cancelled')
  })

  test('stdin defaults to ignore: no writable stream, and the process reads EOF', async () => {
    const { executor, spec } = await setup()
    const run = await executor.start(spec('cat; echo done'))
    expect(run.stdin).toBeNull()
    expect(await run.exit).toEqual({ kind: 'exited', code: 0 })
    expect(run.info().stdout.text).toBe('done\n')
  })

  test('an invalid stdin or protocol setting fails before anything runs', async () => {
    const { executor, spec } = await setup()
    const codes = await Promise.all(
      [
        spec('true', { stdin: 'inherit' as never }),
        spec('true', { protocol: { stream: 'stdin' as never, onMessage: () => {} } }),
        spec('true', { protocol: { stream: 'stdout', onMessage: () => {}, limitBytes: 0 } }),
        spec('true', { limits: { timeoutMs: 0, idleTimeoutMs: -1 } }),
      ].map((s) => executor.start(s).then(() => 'started', (e: { code: string }) => e.code)),
    )
    expect(codes).toEqual(['invalid_stdio', 'invalid_stdio', 'invalid_limits', 'invalid_limits'])
  })
})

describe('idle timeout', () => {
  test('a process that emits nothing is ended as an idle timeout and leaves no process of its group', async () => {
    const { executor, spec } = await setup({ graceMs: 200 })
    const run = await executor.start(spec('sleep 30 & wait', { limits: { timeoutMs: 0, idleTimeoutMs: 300 } }))
    const exit = await run.exit
    const info = run.info()
    expect(exit).toEqual({ kind: 'timeout', code: null, signal: 'SIGTERM' })
    expect(info.termination!.reason).toBe('idle-timeout')
    expect(info.endedAt! - info.startedAt).toBeGreaterThanOrEqual(300)
    expect(await until(() => groupPids(run.pid).length === 0)).toBe(true)
    evidence.idleExit = { exit, reason: info.termination!.reason, groupLeft: groupPids(run.pid).length }
  })

  test('display output resets the idle clock; input does not', async () => {
    const { executor, spec } = await setup({ graceMs: 200 })
    const talking = await executor.start(spec('for i in 1 2 3 4 5 6; do echo tick; sleep 0.1; done', { limits: { timeoutMs: 0, idleTimeoutMs: 300 } }))
    expect(await talking.exit).toEqual({ kind: 'exited', code: 0 })

    const fed = await executor.start(spec('exec cat >/dev/null', { stdin: 'pipe', limits: { timeoutMs: 0, idleTimeoutMs: 300 } }))
    const feeder = setInterval(() => fed.stdin!.write('x\n'), 50)
    try {
      expect((await fed.exit).kind).toBe('timeout')
    } finally {
      clearInterval(feeder)
    }
    expect(fed.info().termination!.reason).toBe('idle-timeout')
  })

  test('the wall-clock timeout keeps its own reason when both are set and it expires first', async () => {
    const { executor, spec } = await setup({ graceMs: 200 })
    const run = await executor.start(spec('while :; do echo x; sleep 0.05; done', { limits: { timeoutMs: 300, idleTimeoutMs: 5000 } }))
    expect((await run.exit).kind).toBe('timeout')
    expect(run.info().termination!.reason).toBe('timeout')
  })
})

describe('protocol channel', () => {
  test('a single 100 KB message arrives whole, without its newline; the other stream stays display output', async () => {
    const { executor, spec } = await setup()
    const messages: Uint8Array[] = []
    const lines: string[] = []
    const run = await executor.start(
      spec('head -c 102400 /dev/zero | tr "\\000" x; echo; echo shown >&2', {
        protocol: { stream: 'stdout', onMessage: (m) => messages.push(m) },
        onLine: (stream, line) => lines.push(`${stream}:${line}`),
      }),
    )
    expect(await run.exit).toEqual({ kind: 'exited', code: 0 })
    const info = run.info()
    expect(messages.length).toBe(1)
    expect(messages[0]!.byteLength).toBe(102400)
    expect(messages[0]!.every((b) => b === 0x78)).toBe(true)
    expect(info.protocol).toEqual({ stream: 'stdout', bytes: 102401, messages: 1, truncated: false, error: null })
    expect(info.stdout).toEqual({ bytes: 0, truncated: false, text: '' })
    expect(info.stderr).toEqual({ bytes: 6, truncated: false, text: 'shown\n' })
    expect(lines).toEqual(['stderr:shown'])
    evidence.protocolBytes = info.protocol!.bytes
    evidence.protocolMessages = info.protocol!.messages
  })

  test('messages are delivered in order, one per newline, and are not capped by the display limit', async () => {
    const { executor, spec } = await setup()
    const messages: string[] = []
    const run = await executor.start(
      spec('printf "a\\n\\nccc\\n" >&2; head -c 5000 /dev/zero | tr "\\000" y >&2; echo >&2', {
        outputLimitBytes: 16,
        protocol: { stream: 'stderr', onMessage: (m) => messages.push(text(m)) },
      }),
    )
    await run.exit
    expect(messages).toEqual(['a', '', 'ccc', 'y'.repeat(5000)])
    expect(run.info().protocol).toMatchObject({ stream: 'stderr', messages: 4, truncated: false, error: null })
  })

  test('a message past the protection limit is an explicit error; it is never delivered in part', async () => {
    const { executor, spec } = await setup()
    const messages: string[] = []
    const errors: string[] = []
    const run = await executor.start(
      spec('echo small; head -c 102400 /dev/zero | tr "\\000" x; echo; echo after', {
        protocol: { stream: 'stdout', limitBytes: 50_000, onMessage: (m) => messages.push(text(m)), onError: (e) => errors.push(e) },
      }),
    )
    expect(await run.exit).toEqual({ kind: 'exited', code: 0 })
    const protocol = run.info().protocol!
    expect(messages).toEqual(['small'])
    expect(errors.length).toBe(1)
    expect(protocol).toMatchObject({ bytes: 6 + 102401 + 6, messages: 1, truncated: true })
    expect(protocol.error).toContain('exceeded its 50000-byte limit')
    expect(errors[0]).toBe(protocol.error!)
    evidence.overLimit = { messages: protocol.messages, truncated: protocol.truncated, error: protocol.error }
  })

  test('a stream that ends inside a message reports it and drops the partial message', async () => {
    const { executor, spec } = await setup()
    const messages: string[] = []
    const run = await executor.start(spec('printf "whole\\npartial"', { protocol: { stream: 'stdout', onMessage: (m) => messages.push(text(m)) } }))
    await run.exit
    expect(messages).toEqual(['whole'])
    expect(run.info().protocol).toMatchObject({ messages: 1, truncated: true, error: expect.stringContaining('ended inside a message') })
  })

  test('protocol counts survive a reopen; a run without a protocol reports null', async () => {
    const { executor, spec, data } = await setup()
    const run = await executor.start(spec('echo one; echo two', { protocol: { stream: 'stdout', onMessage: () => {} } }))
    await run.exit
    const plain = await executor.start(spec('echo plain'))
    await plain.exit
    expect(plain.info().protocol).toBeNull()
    await executor.close()
    const reopened = await open({ dataDir: data })
    expect(reopened.get(run.id)!.protocol).toEqual({ stream: 'stdout', bytes: 8, messages: 2, truncated: false, error: null })
    expect(reopened.get(plain.id)!.protocol).toBeNull()
  })
})

describe('schema', () => {
  test('a version 1 executor database reopens with its runs intact', async () => {
    const { data } = tempBase()
    mkdirSync(data, { recursive: true, mode: 0o700 })
    const db = new Database(join(data, 'executor.sqlite'), { create: true })
    db.run(`CREATE TABLE runs (
      id TEXT PRIMARY KEY, pid INTEGER NOT NULL, pid_start INTEGER, started_at INTEGER NOT NULL, ended_at INTEGER, exit TEXT, termination TEXT,
      stdout_bytes INTEGER NOT NULL DEFAULT 0, stdout_truncated INTEGER NOT NULL DEFAULT 0, stderr_bytes INTEGER NOT NULL DEFAULT 0, stderr_truncated INTEGER NOT NULL DEFAULT 0)`)
    db.run(`INSERT INTO runs (id, pid, started_at, ended_at, exit, stdout_bytes) VALUES ('old', 1, 10, 20, '{"kind":"exited","code":0}', 3)`)
    db.run('PRAGMA user_version = 1')
    db.close()
    const executor = await open({ dataDir: data })
    expect(executor.get('old')).toMatchObject({ status: 'ended', exit: { kind: 'exited', code: 0 }, stdout: { bytes: 3 }, protocol: null })
  })
})
