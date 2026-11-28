import { afterAll, afterEach, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, open, tempBase } from '../runtime/helpers'
import { write } from '../workspace/helpers'
import { evidence, groupAlive, startFakeProvider, waitUntil } from './helpers'

const fake = startFakeProvider()
afterEach(cleanup)
afterAll(() => fake.stop())

test('SIGKILL of the host while Pi streams: the reopen marks the run interrupted, takes no post, and the project is at its checkpoint', async () => {
  const { project, data } = tempBase()
  write(project, { 'a.txt': 'checkpoint content' })
  const child = Bun.spawn([process.execPath, join(import.meta.dir, 'pi-child.ts'), JSON.stringify({ data, project, provider: fake.provider })], { stdout: 'pipe', stderr: 'inherit' })
  let report: { id: string; executorRunId: string; pid: number; deltas: number; info: Record<string, unknown> }
  try {
    const reader = (child.stdout as ReadableStream<Uint8Array>).getReader()
    let text = ''
    const deadline = setTimeout(() => child.kill('SIGKILL'), 20_000)
    while (!text.includes('\n')) {
      const { value, done } = await reader.read()
      if (done) throw new Error('the host child exited before reporting')
      text += new TextDecoder().decode(value)
    }
    clearTimeout(deadline)
    report = JSON.parse(text.slice(0, text.indexOf('\n')))
    expect(report.info).toMatchObject({ mode: 'agent-host', status: 'running', preCheckpoint: 1, postCheckpoint: null })
    expect(groupAlive(report.pid)).toBe(true)
  } finally {
    child.kill('SIGKILL')
    await child.exited
  }
  const groupAfterKill = groupAlive(report.pid)

  const runtime = await open(data)
  const info = runtime.get(report.id)!
  await waitUntil('the Pi process group to be gone', () => !groupAlive(report.pid))
  const history = await runtime.workspace.history('ws')
  const projectFiles = readdirSync(project, { recursive: true, encoding: 'utf8' }).sort()

  evidence('5-crash', {
    host: { signal: child.signalCode, deltasBeforeKill: report.deltas },
    pgid: report.pid,
    groupAliveRightAfterKill: groupAfterKill,
    groupAliveAfterReopen: groupAlive(report.pid),
    executorStartup: runtime.executor.startup,
    recovered: runtime.recovered,
    releasedLeases: runtime.releasedLeases.map((lease) => lease.runId),
    run: { status: info.status, exit: info.exit, preCheckpoint: info.preCheckpoint, postCheckpoint: info.postCheckpoint, postTrusted: info.postTrusted, postError: info.postError, recovery: info.recovery },
    history: history.map((h) => [h.seq, h.kind, h.reason ?? h.from]),
    projectFiles,
    'a.txt': readFileSync(join(project, 'a.txt'), 'utf8'),
  })
  expect(child.signalCode).toBe('SIGKILL')
  expect(info).toMatchObject({
    mode: 'agent-host',
    status: 'interrupted',
    exit: { kind: 'interrupted' },
    preCheckpoint: 1,
    postCheckpoint: null,
    postTrusted: false,
    recovery: { reason: 'the runtime stopped while the agent host was running', rewoundTo: null, rewindSeq: null },
  })
  expect(runtime.releasedLeases.map((lease) => lease.runId)).toEqual([report.id])
  expect(runtime.lease('ws')).toBeUndefined()
  expect(groupAlive(report.pid)).toBe(false)
  expect(history.map((h) => [h.seq, h.kind])).toEqual([[1, 'checkpoint']])
  expect(projectFiles).toEqual(['a.txt'])
  expect(readFileSync(join(project, 'a.txt'), 'utf8')).toBe('checkpoint content')
}, 40_000)
