import { afterAll, afterEach, expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PiSessionStore, startPiSession, type PiHost } from '../../server/pi'
import { askApproval } from '../../server/runtime'
import { SessionStore } from '../../server/sessions/session-store'
import { cleanup, open, tempBase } from '../runtime/helpers'
import { write } from '../workspace/helpers'
import { collect, evidence, groupAlive, startFakeProvider, waitUntil, within } from './helpers'

const fake = startFakeProvider()
const hosts: PiHost[] = []
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.cancel()
  await cleanup()
})
afterAll(() => fake.stop())

test('SIGKILL of the host while Pi waits for approval: the run is interrupted with no post, the approval is gone for good, nothing ran and no Pi process remains', async () => {
  const { base, project, data } = tempBase()
  write(project, { 'a.txt': 'checkpoint content' })
  const db = join(base, 'bangent.sqlite')
  const sessions = new SessionStore({ path: db })
  const chat = sessions.forOwner('user-test').create().id
  sessions.close()

  const child = Bun.spawn([process.execPath, join(import.meta.dir, 'approval-child.ts'), JSON.stringify({ data, project, db, chat, provider: fake.provider })], { stdout: 'pipe', stderr: 'inherit' })
  let report: { id: string; piSessionId: string; pid: number; requestId: string; approval: { approvalId: string }; pending: unknown[]; socketPath: string; token: string; info: Record<string, unknown> }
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
    expect(report.pending).toMatchObject([{ approvalId: report.approval.approvalId, argv: ['sh', '-c', 'printf crash > crash.txt'], decision: null }])
    expect(groupAlive(report.pid)).toBe(true)
  } finally {
    child.kill('SIGKILL')
    await child.exited
  }
  const groupAfterKill = groupAlive(report.pid)

  const runtime = await open(data, { bridge: { approval: askApproval, onAudit: () => {} } })
  const info = runtime.get(report.id)!
  await waitUntil('the Pi process group to be gone', () => !groupAlive(report.pid))
  const pgrep = Bun.spawnSync(['pgrep', '-g', String(report.pid)])
  const pgrepLine = `$ pgrep -g ${report.pid} -> exit ${pgrep.exitCode}, stdout ${JSON.stringify(pgrep.stdout.toString())}`
  console.log(pgrepLine)
  const oldSocket = await fetch('http://bridge/approvals/' + report.approval.approvalId, {
    unix: report.socketPath,
    method: 'POST',
    headers: { authorization: `Bearer ${report.token}` },
    body: JSON.stringify({ confirmed: true }),
  }).then(
    (r) => `HTTP ${r.status}`,
    (error: Error) => `${(error as { code?: string }).code ?? error.name}: ${error.message}`,
  )
  const history = await runtime.workspace.history('ws')

  const store = new PiSessionStore({ path: db })
  const reopened = await startPiSession(store, chat, { runtime, workspace: 'ws', projectRoot: project, holder: chat, agentDir: join(data, 'agent'), stateDir: join(data, 'pi'), provider: fake.provider })
  hosts.push(reopened.host)
  const answeredOld = reopened.host.respond(report.requestId, true)
  const followUp = await within('agent_settled', 20_000, collect(reopened.host.rpc.prompt('Say hello.')))
  const newPending = reopened.host.run.bridge!.pending()
  const decidedOld = reopened.host.run.bridge!.decide(report.approval.approvalId, 'allow')
  await reopened.host.close()
  store.close()
  const projectFiles = readdirSync(project, { recursive: true, encoding: 'utf8' }).sort()

  evidence('approval-crash', {
    host: { signal: child.signalCode },
    waitingFor: { requestId: report.requestId, approvalId: report.approval.approvalId, pendingBeforeKill: report.pending.length },
    pgid: report.pid,
    groupAliveRightAfterKill: groupAfterKill,
    groupAliveAfterReopen: groupAlive(report.pid),
    pgrep: { exit: pgrep.exitCode, stdout: pgrep.stdout.toString() },
    recovered: runtime.recovered,
    releasedLeases: runtime.releasedLeases.map((lease) => lease.runId),
    staleSocketsRemoved: runtime.staleSockets,
    oldSocketAfterReopen: { exists: existsSync(report.socketPath), confirm: oldSocket },
    run: { status: info.status, exit: info.exit, preCheckpoint: info.preCheckpoint, postCheckpoint: info.postCheckpoint, postTrusted: info.postTrusted, postError: info.postError, recovery: info.recovery },
    nestedRuns: runtime.children(report.id).length,
    history: history.map((h) => [h.seq, h.kind, h.reason ?? h.from]),
    reopenedPi: {
      sessionId: reopened.state.sessionId,
      resumed: reopened.resumed,
      answerOldRequest: answeredOld,
      decideOldApproval: decidedOld,
      uiRequestsOnFollowUp: followUp.filter((e) => e.type === 'extension_ui_request').length,
      pendingOnNewBridge: newPending.length,
      nestedRunsOfNewHost: runtime.children(reopened.host.run.id).length,
    },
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
  expect(runtime.children(report.id)).toEqual([])
  expect(runtime.releasedLeases.map((lease) => lease.runId)).toEqual([report.id])
  expect(runtime.staleSockets).toEqual([report.socketPath])
  expect(existsSync(report.socketPath)).toBe(false)
  expect(oldSocket).not.toStartWith('HTTP')
  expect(pgrep.exitCode).toBe(1)
  expect(pgrep.stdout.toString()).toBe('')
  expect(groupAlive(report.pid)).toBe(false)
  expect(history.map((h) => [h.seq, h.kind])).toEqual([[1, 'checkpoint']])
  expect(reopened.resumed).toBe(true)
  expect(reopened.state.sessionId).toBe(report.piSessionId)
  expect(answeredOld).toBe(false)
  expect(decidedOld).toBe(false)
  expect(followUp.filter((e) => e.type === 'extension_ui_request')).toEqual([])
  expect(newPending).toEqual([])
  expect(runtime.children(reopened.host.run.id)).toEqual([])
  expect(existsSync(join(project, 'crash.txt'))).toBe(false)
  expect(projectFiles).toEqual(['a.txt'])
  expect(readFileSync(join(project, 'a.txt'), 'utf8')).toBe('checkpoint content')
}, 60_000)
