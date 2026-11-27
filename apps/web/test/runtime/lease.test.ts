import { Database } from 'bun:sqlite'
import { afterAll, afterEach, describe, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { RunSpec } from '../../server/executor'
import type { LocalRuntime, RuntimeStart } from '../../server/runtime'
import { write } from '../workspace/helpers'
import { cleanup, open, rejection, startChild, tempBase } from './helpers'

afterEach(cleanup)

const evidence: { nested: unknown[]; parallel: unknown; thirdParty: unknown; reacquired: unknown } = { nested: [], parallel: null, thirdParty: null, reacquired: null }
afterAll(() => console.log('lease:', JSON.stringify(evidence)))

type Spec = RuntimeStart['spec']
const sh = (script: string, extra: Partial<Omit<RunSpec, 'projectRoot'>> = {}): Spec => ({ argv: ['sh', '-c', script], cwd: '', limits: { timeoutMs: 0 }, ...extra })
const agentSpec = (onMessage: (message: string) => void = () => {}): Spec =>
  sh('while read -r line; do echo "ack:$line"; done', { stdin: 'pipe', protocol: { stream: 'stdout', onMessage: (m) => onMessage(new TextDecoder().decode(m)) } })
const read = (dir: string, path = 'a.txt') => readFileSync(join(dir, path), 'utf8')

async function until(check: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('condition not met in time')
    await Bun.sleep(10)
  }
}

function groupAlive(pgid: number): boolean {
  return Bun.spawnSync(['pgrep', '-g', String(pgid)]).exitCode === 0
}

async function startAgent(runtime: LocalRuntime, project: string, holder = 'pi', onMessage?: (message: string) => void) {
  return runtime.start({ workspace: 'ws', projectRoot: project, holder, mode: 'agent-host', spec: agentSpec(onMessage) })
}

/** At most one runs at a time: a second one inside the window finds `.lock` and exits 9. */
const exclusive = (i: number) => sh(`[ -e .lock ] && exit 9; : > .lock; echo ${i} >> order.txt; sleep 0.2; rm .lock`)

describe('agent-host lease', () => {
  test('nested commands started together run one after another, each with pre and post checkpoints; another workspace runs in parallel; a third party is refused', async () => {
    const { project, base, data } = tempBase()
    const other = join(base, 'other')
    write(project, { 'a.txt': 'a' })
    write(other, { 'b.txt': 'b' })
    const runtime = await open(data)
    const acks: string[] = []
    const agent = await startAgent(runtime, project, 'pi', (m) => acks.push(m))
    expect(runtime.lease('ws')).toMatchObject({ workspace: 'ws', runId: agent.id, holder: 'pi' })
    agent.stdin!.write('hello\n')
    await until(() => acks.length === 1)

    const parallel = runtime.start({ workspace: 'other', projectRoot: other, spec: sh('echo started; sleep 1') })
    const nestedStarts = [1, 2, 3].map((i) => runtime.start({ workspace: 'ws', projectRoot: project, holder: 'pi', parentRunId: agent.id, spec: exclusive(i) }))
    const refused = await Promise.all([
      rejection(runtime.start({ workspace: 'ws', projectRoot: project, holder: 'intruder', spec: sh('true') })),
      rejection(runtime.start({ workspace: 'ws', projectRoot: project, holder: 'intruder', mode: 'agent-host', spec: agentSpec() })),
      rejection(runtime.start({ workspace: 'ws', projectRoot: project, holder: 'pi', spec: sh('true') })),
      rejection(runtime.start({ workspace: 'ws', projectRoot: project, holder: 'pi', mode: 'agent-host', spec: agentSpec() })),
      rejection(runtime.start({ workspace: 'ws', projectRoot: project, holder: 'pi', parentRunId: 'not-the-agent', spec: sh('true') })),
    ])
    for (const error of refused) {
      expect(error.code).toBe('workspace_busy')
      expect(error.message).toContain('held by session pi')
    }
    const nested = await Promise.all(nestedStarts)
    const exits = await Promise.all(nested.map((n) => n.exit))
    const parallelRun = await parallel
    const parallelOverlapped = parallelRun.info().status === 'running'
    expect(agent.info()).toMatchObject({ status: 'running', mode: 'agent-host' })
    expect((await rejection(runtime.rewind(nested[0]!.id, 'before'))).code).toBe('workspace_running')

    expect(exits).toEqual([0, 0, 0].map((code) => ({ kind: 'exited', code })))
    expect(read(project, 'order.txt')).toBe('1\n2\n3\n')
    const infos = nested.map((n) => n.info())
    expect(infos.map((i) => [i.preCheckpoint, i.postCheckpoint])).toEqual([
      [2, 3],
      [4, 5],
      [6, 7],
    ])
    for (const info of infos) expect(info).toMatchObject({ mode: 'command', parentRunId: agent.id, status: 'ended', postTrusted: true, protocol: null })
    const intervals = infos.map((i) => [i.startedAt, i.endedAt!])
    for (let i = 1; i < intervals.length; i++) expect(intervals[i]![0]).toBeGreaterThanOrEqual(intervals[i - 1]![1])

    expect(await parallelRun.exit).toEqual({ kind: 'exited', code: 0 })
    expect(parallelRun.info()).toMatchObject({ workspace: 'other', preCheckpoint: 1, postCheckpoint: 2, mode: 'command', parentRunId: null })

    agent.stdin!.end()
    expect(await agent.exit).toEqual({ kind: 'exited', code: 0 })
    expect(runtime.lease('ws')).toBeUndefined()
    const agentInfo = agent.info()
    expect(agentInfo).toMatchObject({
      mode: 'agent-host',
      parentRunId: null,
      status: 'ended',
      preCheckpoint: 1,
      postCheckpoint: 8,
      postTrusted: true,
      stdout: { bytes: 0, truncated: false },
      protocol: { bytes: 10, messages: 1, truncated: false, error: null },
    })
    const history = await runtime.workspace.history('ws')
    expect(history.map((h) => h.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])

    const after = await runtime.start({ workspace: 'ws', projectRoot: project, holder: 'intruder', spec: sh('true') })
    expect(await after.exit).toEqual({ kind: 'exited', code: 0 })

    evidence.nested = infos.map((i) => ({ pre: i.preCheckpoint, post: i.postCheckpoint, exit: i.exit, parent: i.parentRunId === agent.id }))
    evidence.parallel = { overlapped: parallelOverlapped, exit: parallelRun.info().exit, checkpoints: [parallelRun.info().preCheckpoint, parallelRun.info().postCheckpoint] }
    evidence.thirdParty = { codes: refused.map((e) => e.code), message: refused[0]!.message, wsCheckpoints: history.length, afterRelease: after.info().exit }
  })

  test('cancelling the agent cancels its running nested command, refuses the queued one and releases the lease', async () => {
    const { project, data } = tempBase()
    write(project, { 'a.txt': 'a' })
    const runtime = await open(data, { executor: { graceMs: 200 } })
    const agent = await startAgent(runtime, project)
    const running = await runtime.start({ workspace: 'ws', projectRoot: project, holder: 'pi', parentRunId: agent.id, spec: sh('echo started; exec sleep 30') })
    const queued = rejection(runtime.start({ workspace: 'ws', projectRoot: project, holder: 'pi', parentRunId: agent.id, spec: sh('touch queued-ran') }))
    while (running.info().stdout.bytes === 0) await Bun.sleep(10)

    expect((await agent.cancel()).kind).toBe('cancelled')
    expect(await running.exit).toMatchObject({ kind: 'cancelled' })
    expect((await queued).code).toBe('invalid_start')
    expect(runtime.lease('ws')).toBeUndefined()
    expect(running.info()).toMatchObject({ status: 'ended', postCheckpoint: 3 })
    expect(agent.info()).toMatchObject({ status: 'ended', exit: { kind: 'cancelled' }, postCheckpoint: 4 })
    expect((await rejection(runtime.start({ workspace: 'ws', projectRoot: project, holder: 'pi', parentRunId: agent.id, spec: sh('true') }))).code).toBe('invalid_start')

    const again = await startAgent(runtime, project, 'someone-else')
    expect(runtime.lease('ws')!.runId).toBe(again.id)
    again.stdin!.end()
    await again.exit
  })

  test('a failed post checkpoint of the agent still releases the lease', async () => {
    const { project, data } = tempBase()
    write(project, { 'a.txt': 'a', 'secret.txt': 's' })
    const runtime = await open(data)
    const agent = await runtime.start({ workspace: 'ws', projectRoot: project, holder: 'pi', mode: 'agent-host', spec: sh('chmod 000 secret.txt') })
    try {
      expect(await agent.exit).toEqual({ kind: 'exited', code: 0 })
      expect(agent.info()).toMatchObject({ status: 'ended', postCheckpoint: null, postTrusted: false })
      expect(agent.info().postError).toStartWith('checkpoint_failed:')
      expect(runtime.lease('ws')).toBeUndefined()
    } finally {
      chmodSync(join(project, 'secret.txt'), 0o600)
    }
    const next = await startAgent(runtime, project, 'other-holder')
    expect(runtime.lease('ws')!.holder).toBe('other-holder')
    next.stdin!.end()
    await next.exit
  })

  test('a nested command needs a running parent in its workspace with the same project root', async () => {
    const { project, base, data } = tempBase()
    const other = join(base, 'other')
    write(project, { 'a.txt': 'a' })
    write(other, { 'b.txt': 'b' })
    const runtime = await open(data)
    expect((await rejection(runtime.start({ workspace: 'ws', projectRoot: project, holder: 'pi', parentRunId: 'missing', spec: sh('true') }))).code).toBe('invalid_start')
    expect((await rejection(runtime.start({ workspace: 'ws', projectRoot: project, mode: 'bogus' as never, spec: sh('true') }))).code).toBe('invalid_start')
    const agent = await startAgent(runtime, project)
    const elsewhere = await rejection(runtime.start({ workspace: 'other', projectRoot: other, holder: 'pi', parentRunId: agent.id, spec: sh('true') }))
    expect(elsewhere.code).toBe('invalid_start')
    const wrongRoot = await rejection(runtime.start({ workspace: 'ws', projectRoot: other, holder: 'pi', parentRunId: agent.id, spec: sh('true') }))
    expect(wrongRoot.code).toBe('invalid_start')
    expect((await runtime.workspace.history('ws')).length).toBe(1)
    agent.stdin!.end()
    await agent.exit
  })
})

describe('crash and reopen', () => {
  test('SIGKILL with an agent and a nested command running: the reopen interrupts both, rewinds only the nested one, and frees the workspace', async () => {
    const { project, data } = tempBase()
    write(project, { 'a.txt': 'original' })
    const { proc, report } = await startChild({ data, project, mode: 'agent' })
    expect(report).not.toBeNull()
    expect(report!.lease).toMatchObject({ runId: report!.agent.id, holder: 'pi' })
    expect(report!.nested).toMatchObject({ parentRunId: report!.agent.id, preCheckpoint: 2, status: 'running' })
    expect(read(project)).toBe('half-written')
    proc.kill('SIGKILL')
    await proc.exited
    for (let i = 0; i < 100 && report!.pids.some(groupAlive); i++) await Bun.sleep(20)

    const runtime = await open(data)
    const leaseAfterReopen = runtime.lease('ws') ?? null
    const agent = runtime.get(report!.agent.id)!
    const nested = runtime.get(report!.nested.id)!
    expect(report!.pids.some(groupAlive)).toBe(false)
    expect(read(project)).toBe('original')
    expect(runtime.lease('ws')).toBeUndefined()
    expect(runtime.releasedLeases).toMatchObject([{ workspace: 'ws', runId: agent.id, holder: 'pi' }])
    expect(agent).toMatchObject({
      mode: 'agent-host',
      status: 'interrupted',
      exit: { kind: 'interrupted' },
      postCheckpoint: null,
      recovery: { reason: 'the runtime stopped while the agent host was running', rewoundTo: null, rewindSeq: null },
      rewindable: { before: true, after: false },
    })
    expect(nested).toMatchObject({ status: 'interrupted', exit: { kind: 'interrupted' }, recovery: { rewoundTo: 2 } })

    const again = await startAgent(runtime, project, 'pi-next')
    const lease = runtime.lease('ws')
    expect(lease).toMatchObject({ runId: again.id, holder: 'pi-next' })
    const child = await runtime.start({ workspace: 'ws', projectRoot: project, holder: 'pi-next', parentRunId: again.id, spec: sh('printf done > a.txt') })
    expect(await child.exit).toEqual({ kind: 'exited', code: 0 })
    again.stdin!.end()
    expect(await again.exit).toEqual({ kind: 'exited', code: 0 })
    expect(read(project)).toBe('done')
    const newAgentExit = again.info().exit

    await runtime.close()
    const reopened = await open(data)
    expect(reopened.recovered).toEqual([])
    expect(reopened.releasedLeases).toEqual([])
    expect(reopened.get(agent.id)).toEqual(agent)

    console.log('crash-reopen:', JSON.stringify({ signal: proc.signalCode, agent: { status: agent.status, recovery: agent.recovery }, nested: { status: nested.status, recovery: nested.recovery }, releasedLeases: runtime.releasedLeases.length }))
    evidence.reacquired = { signal: proc.signalCode, agentStatus: agent.status, nestedStatus: nested.status, nestedRewoundTo: nested.recovery?.rewoundTo, leaseAfterReopen, newHolder: lease!.holder, newAgentExit }
  })
})

describe('schema', () => {
  test('a version 1 runtime database reopens with its runs as commands', async () => {
    const { data } = tempBase()
    mkdirSync(data, { recursive: true, mode: 0o700 })
    const db = new Database(join(data, 'runtime.sqlite'), { create: true })
    db.run(`CREATE TABLE runs (
      id TEXT PRIMARY KEY, workspace TEXT NOT NULL, project_root TEXT NOT NULL, holder TEXT NOT NULL, executor_run_id TEXT, status TEXT NOT NULL,
      pre_seq INTEGER, post_seq INTEGER, post_trusted INTEGER NOT NULL DEFAULT 0, post_error TEXT, start_error TEXT, recovery TEXT, exit TEXT,
      started_at INTEGER NOT NULL, ended_at INTEGER);
      CREATE INDEX runs_unfinished ON runs (status) WHERE status IN ('running', 'posting');`)
    db.run(`INSERT INTO runs (id, workspace, project_root, holder, status, pre_seq, post_seq, post_trusted, exit, started_at, ended_at)
      VALUES ('old', 'ws', '/nowhere', 'runtime', 'ended', 1, 2, 1, '{"kind":"exited","code":0}', 10, 20)`)
    db.run('PRAGMA user_version = 1')
    db.close()
    const runtime = await open(data)
    expect(runtime.get('old')).toMatchObject({ mode: 'command', parentRunId: null, status: 'ended', preCheckpoint: 1, postCheckpoint: 2, exit: { kind: 'exited', code: 0 }, protocol: null })
    expect(runtime.lease('ws')).toBeUndefined()
  })
})
