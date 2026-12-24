import type { JsonObject, JsonValue } from '@bangent/protocol'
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
const env = { BANGENT_PROVIDER: 'fake', BANGENT_SANDBOX_URL: 'http://sandbox.invalid', BANGENT_SANDBOX_TOKEN: crypto.randomUUID() }
let server: Booted
let id: string
let due: number
let reads: number
let during: (() => Promise<void>) | undefined
let wire: Response

function report(head: string, results: Array<string>, oid = head, state = 'OPEN', names = required) {
  const nodes = results.map((conclusion, i) => ({ __typename: 'CheckRun', name: required[i], checkSuite: { app: { databaseId: 73 } },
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
  expect(await notes()).toEqual(['CI · demo/project#42 · aaaaaaaaaaaa · 有必跑检查未通过，继续跟踪。'])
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
  expect(reads).toBe(3)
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
