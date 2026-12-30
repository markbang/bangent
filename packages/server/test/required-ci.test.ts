import type { JsonObject, JsonValue, Workbench } from '@bangent/protocol'
import { Database } from 'bun:sqlite'
import { afterEach, expect, test } from 'bun:test'
import { deliverNext } from '../../agent/src/follow-ups/worker'
import { assistantText, boot, cleanup, follow, settled, tempBase } from './helpers'
import type { Booted } from './helpers'

const a = 'a'.repeat(40)
const b = 'b'.repeat(40)
const target = { repo: 'demo/project', pr: 42, language: 'zh' }
const watch = { ...target, action: 'ci_until_green' }
const once = { ...target, action: 'ci' }
const required = ['linux', 'android']
const detailsUrl = 'https://github.com/demo/project/actions/runs/24/job/8'
const checkUrl = 'https://github.com/demo/project/runs/32'
const env = { BANGENT_PROVIDER: 'fake', BANGENT_SANDBOX_URL: 'http://sandbox.invalid', BANGENT_SANDBOX_TOKEN: crypto.randomUUID() }
let server: Booted
let id: string
let due: number
let reads: number
let stops: number
let during: (() => Promise<void>) | undefined
let wire: Response

function report(head: string, results: Array<string>, oid = head, state = 'OPEN', names = required) {
  const nodes = results.map((conclusion, i) => ({ __typename: 'CheckRun', name: required[i], checkSuite: { app: { databaseId: 73 } },
    detailsUrl: i === 0 ? detailsUrl : 'https://ci.example.test/report?token=secret', url: i === 0 ? null : checkUrl,
    isRequired: names.includes(required[i]), status: conclusion ? 'COMPLETED' : 'IN_PROGRESS', conclusion: conclusion || null }))
  const pageInfo = { hasNextPage: false }
  const rules = names.length ? [{ type: 'REQUIRED_STATUS_CHECKS', parameters: { requiredStatusChecks: names.map(context => ({ context, integrationId: 73 })) } }] : []
  const pullRequest = { state, headRefOid: head, baseRefName: 'main',
    baseRef: { branchProtectionRule: null, refUpdateRule: null, rules: { totalCount: rules.length, pageInfo, nodes: rules } },
    commits: { nodes: [{ commit: { oid, statusCheckRollup: { contexts: { totalCount: nodes.length, pageInfo, nodes } } } }] } }
  return frame({ data: { repository: { pullRequest } } })
}
function frame(data: JsonValue, exit = 0) {
  const out = Buffer.from(JSON.stringify(data)).toString('base64')
  return new Response(`${JSON.stringify({ out })}\n${JSON.stringify({ exit })}\n`)
}
async function sandboxFetch(request: Request) {
  if (new URL(request.url).pathname === '/exec/kill') {stops++; return Response.json({ value: true })}
  const result = wire
  reads++
  const callback = during
  during = undefined
  await callback?.()
  return new URL(request.url).pathname === '/exec' ? result : new Response(null, { status: 400 })
}
const jobs = () => server.store.followUps.list(id)
const view = async () => (await server.snapshot(id)).view
const notes = async () => (await view()).messages.flatMap(m => m.role === 'custom' ? [m.content] : [])
async function chat(input: JsonObject, confirm?: boolean) {
  const from = await server.snapshot(id)
  const previous = reads
  expect((await server.prompt(id, `[[follow_up: ${JSON.stringify(input)}]]`)).status).toBe(200)
  if (confirm !== undefined) {
    const { view } = await follow(server, id, v => !!v.dialogs.length, { from })
    const dialog = view.dialogs[0]
    expect(dialog.method).toBe('confirm')
    if (dialog.method === 'confirm' && input === watch) {
      expect(dialog.message).toContain('失败后继续跟踪')
      expect(dialog.message).toContain('不合并')
      expect(jobs()).toHaveLength(0)
    }
    expect((await server.call('POST', `/api/sessions/${id}/ui/${dialog.id}`, { confirmed: confirm })).status).toBe(200)
  }
  const result = (await follow(server, id, settled, { from })).view
  expect(reads).toBe(previous)
  return assistantText(result)
}
async function ack(resultId = '') {
  expect((await server.call('POST', `/api/sessions/${id}/result/ack`, { resultId: resultId || (await view()).resultId })).status).toBe(204)
}
async function start(action = watch) {
  reads = 0
  stops = 0
  server = await boot(tempBase(), { env, sandboxFetch })
  id = await server.session()
  await chat(action, false)
  expect(jobs()).toHaveLength(0)
  await chat(action, true)
  due = jobs()[0].due
  await ack()
}
async function restart() {
  const { base } = server
  await server.close()
  server = await boot(base, { env, sandboxFetch })
  expect(server.pi.hosts.get(id)).toBeUndefined()
}
function tick(ms: number, response: Response) {
  wire = response
  return deliverNext(server.store, server.pi, due + ms)
}
const green = (head = b) => report(head, ['SUCCESS', 'SUCCESS'])
afterEach(async () => {
  during = undefined
  await server?.close()
  cleanup()
})

test('a private watch survives failure and ack; stale or incomplete results cannot finish it', async () => {
  await start()
  expect(await chat({ action: 'list' })).toContain('必跑检查全部通过')
  expect(await chat(once, true)).toContain('Already scheduled')
  expect(jobs()).toHaveLength(1)
  await ack()
  await tick(0, report(a, ['', '']))
  expect(await tick(119_999, green())).toBe(false)
  expect(await notes()).toEqual([])
  const from = await server.snapshot(id)
  await tick(120_000, report(a, ['FAILURE', 'CANCELLED']))
  const failure = (await view()).resultId
  expect(failure).toBeString()
  const { records } = await follow(server, id, v => v.resultId === failure, { from })
  expect(records.some(r => r.type === 'agent_start')).toBe(false)
  expect(await notes()).toEqual([`CI · demo/project#42 · aaaaaaaaaaaa · 有必跑检查未通过，继续跟踪。\n• linux\n${detailsUrl}\n• android\n${checkUrl}`])
  await ack()
  await restart()
  await tick(240_000, report(a, ['CANCELLED', 'FAILURE']))
  await tick(360_000, report(a, ['FAILURE', 'FAILURE']))
  await tick(480_000, report(b, ['SUCCESS']))
  await tick(600_000, report(b, ['SUCCESS', 'SUCCESS'], a))
  expect(reads).toBe(6)
  expect(jobs()).toHaveLength(1)
  expect(await notes()).toHaveLength(1)
  expect((await view()).resultId).toBeUndefined()
  await tick(720_000, green())
  const success = (await view()).resultId
  expect(success).toBeString()
  expect(success).not.toBe(failure)
  await ack(failure)
  expect((await view()).resultId).toBe(success)
  await ack()
  expect(await tick(840_000, green())).toBe(false)
  expect(jobs()).toHaveLength(0)
  expect(await notes()).toHaveLength(2)
  expect((await notes())[1]).toContain('bbbbbbbbbbbb · 必跑检查全部通过')
  expect(await chat({ action: 'list' })).not.toContain('bbbbbbbbbbbb')
  await server.call('PATCH', `/api/sessions/${id}`, { shared: true })
  const shared = await server.api.fetch(new Request(`http://localhost/api/shared/sessions/${id}`))
  expect(shared.status).toBe(200)
  expect(await shared.text()).not.toContain('bbbbbbbbbbbb')
}, 20_000)

test('a crash after the Pi append replays the receipt, not the read or note, then the same head can pass', async () => {
  await start()
  const delivery = jobs()[0].delivery
  const db = new Database(`${server.base}/data/bangent.sqlite`)
  try {
    db.exec("CREATE TRIGGER crash BEFORE UPDATE OF result_id ON sessions BEGIN SELECT RAISE(ABORT, 'receipt interrupted'); END")
    await expect(tick(0, report(a, ['NEUTRAL', 'SKIPPED']))).rejects.toThrow('receipt interrupted')
    db.exec('DROP TRIGGER crash')
  } finally {db.close()}
  await restart()
  await tick(60_000, green(a))
  expect(reads).toBe(1)
  expect((await view()).resultId).toBe(delivery)
  expect(jobs()[0].delivery).not.toBe(delivery)
  await tick(180_000, report(a, ['FAILURE']))
  expect(await notes()).toHaveLength(1)
  await tick(300_000, green(a))
  expect(await notes()).toHaveLength(2)
  expect(jobs()).toHaveLength(0)
}, 20_000)

test('a superseded lease cannot publish late green; rejecting cancellation keeps watching, confirming discards in-flight green', async () => {
  await start()
  const task = jobs()[0]
  during = async () => {await tick(60_000, report(b, ['SUCCESS']))}
  await tick(0, green(a))
  expect(reads).toBe(2)
  expect(await notes()).toHaveLength(0)
  const cancel = { action: 'cancel', id: task.id }
  await chat(cancel, false)
  expect(jobs()).toHaveLength(1)
  during = async () => {await chat(cancel, true)}
  await tick(180_000, green())
  expect(jobs()).toHaveLength(0)
  expect(await notes()).toHaveLength(0)
}, 20_000)

test.each(['archived', 'shared'])('a chat made %s during a read cannot receive or resume the watch', async field => {
  await start()
  during = async () => {await server.call('PATCH', `/api/sessions/${id}`, { [field]: true })}
  await tick(0, green())
  await server.call('PATCH', `/api/sessions/${id}`, { [field]: false })
  expect(await tick(120_000, green())).toBe(false)
  expect(await notes()).toHaveLength(0)
  expect((await view()).resultId).toBeUndefined()
})

test('closed, no requirements, unreadable, and expired watches stop once without claiming success', async () => {
  await start()
  for (const [response, reason, time] of [
    [report(a, ['SUCCESS'], a, 'CLOSED'), '已关闭', 0],
    [report(a, ['SUCCESS'], a, 'MERGED'), '已合并', 0],
    [report(a, ['SUCCESS'], a, 'OPEN', []), '未设置必跑检查', 0],
    [frame({ error: 'sensitive-external-text' }, 4), '无法核实', 0],
    [green(), '24 小时', 86_400_000],
  ] as const) {
    if (!jobs().length) {await chat(watch, true)}
    due = jobs()[0].due
    await tick(time, response)
    const text = (await notes()).at(-1)
    expect(text).toContain(reason)
    expect(text).not.toContain('sensitive-external-text')
    expect(jobs()).toHaveLength(0)
  }
  expect(reads).toBe(4)
}, 20_000)

type Control = { id: string; version: string; paused: boolean; expires: number }
const path = () => `/api/sessions/${id}/follow-ups`
async function controls() {
  const answer = await server.call<{ items: Array<Control> }>('GET', path())
  expect(answer.status).toBe(200)
  return answer.body.items
}
const change = (item: Control, action: string) => server.call<{ items: Array<Control> }>('POST', path(), { id: item.id, version: item.version, action })

test('Pi and the private controls share confirmed state and retain the full set of failed heads across pauses', async () => {
  await start()
  const [active] = await controls()
  const pause = { action: 'pause', id: active.id }
  await chat(pause, false)
  expect(await controls()).toEqual([active])
  await ack()
  await tick(0, report(a, ['FAILURE', 'CANCELLED']))
  expect(await controls()).toEqual([active])
  await chat(pause, true)
  const [paused] = await controls()
  expect(paused).toEqual({ ...active, paused: true, version: expect.any(String) })
  expect(paused.version).not.toBe(active.version)
  expect(await chat({ action: 'list' })).toContain('"paused":true')
  await chat({ action: 'resume', id: paused.id }, false)
  expect(await controls()).toEqual([paused])
  await ack()
  await restart()
  expect(await tick(120_000, green())).toBe(false)
  expect(await controls()).toEqual([paused])
  expect(server.pi.hosts.get(id)).toBeUndefined()
  expect(reads).toBe(1)
  expect((await view()).resultId).toBeUndefined()
  expect(await notes()).toHaveLength(1)
  const resumed = await change(paused, 'resume')
  expect(resumed.status).toBe(200)
  const [current] = resumed.body.items
  expect(current).toEqual({ ...active, version: expect.any(String) })
  expect(current.version).not.toBe(active.version)
  expect((await change(active, 'cancel')).status).toBe(409)
  await tick(240_000, report(a, ['FAILURE', 'FAILURE']))
  expect((await view()).resultId).toBeUndefined()
  const samePrefix = a.slice(0, 12) + 'c'.repeat(28)
  await tick(360_000, report(samePrefix, ['FAILURE', 'SUCCESS']))
  expect(await notes()).toHaveLength(2)
  expect((await notes())[1]).toEndWith(`• linux\n${detailsUrl}`)
  await ack()
  await tick(480_000, report(a, ['FAILURE', 'FAILURE']))
  expect((await view()).resultId).toBeUndefined()
  const from = await server.snapshot(id)
  await tick(600_000, green())
  const { records } = await follow(server, id, v => !!v.resultId, { from })
  expect(records.some(record => record.type === 'agent_start')).toBe(false)
  expect(await notes()).toHaveLength(3)
  expect((await notes())[2]).toContain('必跑检查全部通过。未执行合并。')
  expect(await controls()).toEqual([])
  expect((await change(current, 'pause')).status).toBe(409)
  expect(await tick(720_000, report(a, ['FAILURE']))).toBe(false)
  expect(reads).toBe(5)
}, 20_000)

test('pause and immediate resume invalidate even a late green with the same lease deadline', async () => {
  await start()
  const [active] = await controls()
  const task = jobs()[0]
  const statuses: Array<number> = []
  during = async () => {
    const paused = await change(active, 'pause')
    const resumed = await change(paused.body.items[0], 'resume')
    statuses.push(paused.status, resumed.status)
    await tick(120_000, report(b, ['FAILURE', 'SUCCESS']))
  }
  await tick(120_000, green(a))
  expect(statuses).toEqual([200, 200])
  expect(reads).toBe(2)
  expect(stops).toBe(1)
  expect(jobs()[0].version).not.toBe(task.version)
  expect(await notes()).toEqual([`CI · demo/project#42 · bbbbbbbbbbbb · 有必跑检查未通过，继续跟踪。\n• linux\n${detailsUrl}`])
  await tick(240_000, green())
  expect(await controls()).toEqual([])
}, 20_000)

test('a reader ignoring cancellation cannot publish a late failure after a newer lease finishes', async () => {
  await start()
  const [active] = await controls()
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  server.pi.followUp.required = async () => {
    entered.resolve()
    await release.promise
    return { head: a, state: 'failed', failures: [{ name: 'late failure' }] }
  }
  const late = deliverNext(server.store, server.pi, due)
  await entered.promise
  const paused = await change(active, 'pause')
  const resumed = await change(paused.body.items[0], 'resume')
  expect(resumed.status).toBe(200)
  server.pi.followUp.required = async () => ({ head: b, state: 'passed' })
  expect(await deliverNext(server.store, server.pi, due + 60_000)).toBe(true)
  expect(await controls()).toEqual([])
  await ack()
  release.resolve()
  expect(await late).toBe(true)
  expect(await notes()).toEqual(['CI · demo/project#42 · bbbbbbbbbbbb · 必跑检查全部通过。未执行合并。'])
  expect((await view()).resultId).toBeUndefined()
  expect(jobs()).toEqual([])
}, 20_000)

test.each(['passed', 'closed', 'merged', 'expired', 'failed'])('a delayed receipt for %s is checked in Pi before the first management action after restart', async state => {
  await start()
  const [active] = await controls()
  const db = new Database(`${server.base}/data/bangent.sqlite`)
  try {
    db.exec("CREATE TRIGGER crash BEFORE UPDATE OF result_id ON sessions BEGIN SELECT RAISE(ABORT, 'receipt interrupted'); END")
    const response = state === 'failed' ? report(a, ['FAILURE']) : report(a, ['SUCCESS', 'SUCCESS'], a, state === 'closed' || state === 'merged' ? state.toUpperCase() : 'OPEN')
    await expect(tick(state === 'expired' ? 86_400_000 : 0, response)).rejects.toThrow('receipt interrupted')
    db.exec('DROP TRIGGER crash')
  } finally {db.close()}
  await restart()
  const board = await server.call<Workbench>('GET', '/api/workbench')
  expect(board.body.followUps.map(item => item.id)).toEqual(state === 'failed' ? [active.id] : [])
  expect(server.pi.hosts.get(id)).toBeUndefined()
  const pause = await change(active, 'pause')
  expect(server.pi.hosts.get(id)).toBeUndefined()
  if (state === 'failed') {
    expect(pause.status).toBe(200)
    expect(await tick(60_000, green())).toBe(false)
    expect((await change(pause.body.items[0], 'resume')).status).toBe(200)
    await tick(120_000, report(a, ['FAILURE']))
    expect((await view()).resultId).toBeUndefined()
    expect(await notes()).toHaveLength(1)
    await tick(240_000, green(b))
    expect(reads).toBe(3)
    expect(await notes()).toHaveLength(2)
  } else {
    expect(pause.status).toBe(409)
    expect(await controls()).toEqual([])
    expect((await change(active, 'cancel')).status).toBe(409)
    expect(await tick(86_460_000, report(b, ['FAILURE']))).toBe(true)
    expect(await notes()).toHaveLength(1)
    expect((await view()).resultId).toBeString()
    expect(reads).toBe(state === 'expired' ? 0 : 1)
  }
  expect(jobs()).toEqual([])
  expect(await tick(86_600_000, green())).toBe(false)
}, 20_000)

test('resuming after the original deadline delivers only one expiry notice without a read', async () => {
  await start()
  const [active] = await controls()
  const paused = await change(active, 'pause')
  expect(active.expires).toBe(due + 86_400_000)
  expect(await tick(86_400_000, green())).toBe(false)
  expect(await notes()).toEqual([])
  await chat({ action: 'resume', id: active.id }, true)
  expect((await controls())[0].expires).toBe(paused.body.items[0].expires)
  expect(await tick(86_400_001, green())).toBe(true)
  expect(await tick(86_520_000, green())).toBe(false)
  expect(await notes()).toEqual(['CI · demo/project#42 · 已到 24 小时上限，未确认必跑检查全部通过。'])
  expect(reads).toBe(0)
  expect(await controls()).toEqual([])
}, 20_000)

test('ordinary CI remains one-shot through restart, including when a duplicate continuing watch is requested', async () => {
  await start(once)
  await restart()
  expect(await chat({ ...watch }, true)).toContain('Already scheduled')
  await tick(0, frame([{ bucket: 'fail' }, { bucket: 'pending' }], 1))
  await tick(120_000, frame([{ bucket: 'fail' }], 1))
  expect(jobs()).toHaveLength(0)
  expect(await tick(240_000, frame([{ bucket: 'pass' }]))).toBe(false)
  expect(await notes()).toEqual(['CI · demo/project#42 · 检查失败或取消'])
}, 20_000)
