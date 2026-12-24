import type { JsonObject } from '@bangent/protocol'
import { afterEach, expect, test } from 'bun:test'
import { deliverNext } from '../../agent/src/follow-ups/worker'
import { agentDirOf, assistantText, boot, cleanup, follow, put, settled, tempBase } from './helpers'
import type { Booted } from './helpers'

let server: Booted
afterEach(async () => {
  await server?.close()
  cleanup()
})

async function chat(id: string, input: string | JsonObject, confirm?: boolean) {
  const from = await server.snapshot(id)
  const text = typeof input === 'string' ? input : `[[follow_up: ${JSON.stringify(input)}]]`
  expect((await server.prompt(id, text, { timeZone: 'Asia/Shanghai' })).status).toBe(200)
  if (confirm !== undefined) {
    const { view } = await follow(server, id, view => !!view.dialogs.length, { from })
    const dialog = view.dialogs[0]
    expect(dialog.method).toBe('confirm')
    expect((await server.call('POST', `/api/sessions/${id}/ui/${dialog.id}`, { confirmed: confirm })).status).toBe(200)
  }
  return (await follow(server, id, settled, { from })).view
}

const reminder = { action: 'reminder', text: '检查展会安排', delayMinutes: 5, language: 'zh' }
const tick = (at: number) => deliverNext(server.store, server.pi, at)
const notes = async (id: string) => (await server.snapshot(id)).view.messages.flatMap(message => message.role === 'custom' ? [message.content] : [])

test('confirmed reminders survive a cold restart, stay out of model input and use the existing unread receipt', async () => {
  const base = tempBase()
  server = await boot(base)
  const id = await server.session()
  await chat(id, reminder, false)
  expect(server.store.followUps.list(id)).toHaveLength(0)
  await chat(id, reminder, true)
  const [job] = server.store.followUps.list(id)
  expect(job.plan).toMatchObject({ timeZone: 'Asia/Shanghai' })
  expect(await tick(job.due - 1)).toBe(false)
  const previous = (await server.snapshot(id)).view.resultId
  await server.close()
  server = await boot(base)
  expect(server.pi.hosts.get(id)).toBeUndefined()
  expect(await tick(job.due)).toBe(true)
  expect(await tick(job.due + 60_000)).toBe(false)
  expect(await notes(id)).toEqual(['提醒 · 检查展会安排'])
  expect(server.store.runsInFlight()).toEqual([])
  await server.close()
  server = await boot(base)
  expect(await notes(id)).toEqual(['提醒 · 检查展会安排'])
  const ack = (resultId?: string) => server.call('POST', `/api/sessions/${id}/result/ack`, { resultId })
  expect((await ack(previous)).status).toBe(204)
  expect((await server.snapshot(id)).view.resultId).toBe(job.delivery)
  expect((await ack(job.delivery)).status).toBe(204)
  expect((await server.snapshot(id)).view.resultId).toBeUndefined()
  expect(assistantText(await chat(id, '[[recall]]'))).not.toContain('提醒 · 检查展会安排')
}, 30_000)

test('daily digest delivers only private project excerpts to a live chat, then can be listed and cancelled', async () => {
  server = await boot(tempBase())
  server.pi.projects.create('Atlas')
  server.pi.projects.create('Other')
  const id = await server.session('Atlas')
  const other = await server.session('Atlas')
  const shared = await server.session('Atlas')
  await chat(other, '[[echo]] 选址杭州')
  await chat(await server.session('Other'), '[[echo]] 跨项目')
  await chat(shared, '[[echo]] 公开的对话')
  await server.call('PATCH', `/api/sessions/${shared}`, { shared: true })
  await chat(id, { action: 'digest', daily: '09:00', language: 'zh' }, true)
  const [job] = server.store.followUps.list(id)
  const from = await server.snapshot(id)
  expect(await tick(job.due)).toBe(true)
  const { view, records } = await follow(server, id, view => view.resultId === job.delivery, { from })
  expect(records.some(record => record.type === 'agent_start')).toBe(false)
  expect(view.running).toBe(false)
  expect(await notes(id)).toEqual(['项目日报 · 最近 24 小时的回复摘录\n• 选址杭州'])
  const [next] = server.store.followUps.list(id)
  expect(next.due).toBe(job.due + 86_400_000)
  expect(next.delivery).not.toBe(job.delivery)
  expect(assistantText(await chat(id, { action: 'list' }))).toContain(job.id)
  expect(assistantText(await chat(other, { action: 'list' }))).not.toContain(job.id)
  await chat(id, { action: 'cancel', id: job.id }, true)
  expect(await tick(next.due)).toBe(false)
}, 30_000)

test('an open question defers delivery and CI results never start a model turn', async () => {
  server = await boot(tempBase())
  const id = await server.session()
  await chat(id, 'waiting for the build')
  const now = Date.now()
  const queue = server.store.followUps
  queue.add(id, { kind: 'ci', repo: 'org/project', pr: 42, language: 'zh', expires: now + 86_400_000 }, now)
  server.pi.followUp.check = async () => 'passed'
  const from = await server.snapshot(id)
  const prompt = server.prompt(id, '/brief')
  const { view } = await follow(server, id, view => !!view.dialogs.length, { from })
  await tick(now)
  expect(await notes(id)).toHaveLength(0)
  await server.call('POST', `/api/sessions/${id}/ui/${view.dialogs[0].id}`, { cancelled: true })
  await prompt
  await tick(now + 60_000)
  expect(await notes(id)).toEqual(['CI · org/project#42 · 检查通过'])
  expect(queue.list(id)).toHaveLength(0)
  expect(server.store.runsInFlight()).toEqual([])
}, 20_000)

test('CI retries pending checks but drops results if the chat is shared during a check', async () => {
  server = await boot(tempBase())
  const id = await server.session()
  await chat(id, 'follow the release')
  const now = Date.now()
  const queue = server.store.followUps
  queue.add(id, { kind: 'ci', repo: 'org/project', pr: 42, language: 'en', expires: now + 86_400_000 }, now)
  server.pi.followUp.check = async () => 'pending'
  expect(await tick(now)).toBe(true)
  expect(await tick(now + 119_999)).toBe(false)
  server.pi.followUp.check = async () => {
    await server.call('PATCH', `/api/sessions/${id}`, { shared: true })
    return 'passed'
  }
  expect(await tick(now + 120_000)).toBe(true)
  expect(queue.list(id)).toHaveLength(0)
  expect(await notes(id)).toEqual([])
})

test('Pi compaction sees the conversation but not a private digest delivered to it', async () => {
  const base = tempBase()
  put(`${agentDirOf(base)}/settings.json`, { compaction: { keepRecentTokens: 10 } })
  server = await boot(base)
  const id = await server.session()
  await chat(id, 'ordinary conversation')
  const live = server.pi.hosts.get(id)
  expect(await live?.deliverFollowUp(crypto.randomUUID(), 'private digest')).toBe(true)
  await chat(id, 'keep this last turn '.repeat(100))
  const from = await server.snapshot(id)
  live?.compact('[[echo]]')
  const { view } = await follow(server, id, v => v.messages.some(m => m.role === 'compactionSummary'), { from })
  const summary = view.messages.find(m => m.role === 'compactionSummary')
  expect(summary?.summary).toContain('ordinary conversation')
  expect(summary?.summary).not.toContain('private digest')
}, 20_000)

async function restartAfterAppend() {
  const base = tempBase()
  server = await boot(base)
  const id = await server.session()
  await chat(id, 'follow release')
  const now = Date.now()
  server.store.followUps.add(id, { kind: 'ci', repo: 'org/project', pr: 42, language: 'en', expires: now + 86_400_000 }, now)
  const [job] = server.store.followUps.list(id)
  const live = server.pi.hosts.get(id)
  expect(await live?.deliverFollowUp(job.delivery, 'Already appended')).toBe(true)
  await server.close()
  server = await boot(base)
  server.pi.followUp.check = async () => { throw new Error('Already delivered: should not poll CI again') }
  return { id, job }
}

test('an open chat can refresh and acknowledge a recovered receipt without another message', async () => {
  const { id, job } = await restartAfterAppend()
  const from = await server.snapshot(id)
  expect(await tick(job.due)).toBe(true)
  const after = await server.snapshot(id)
  expect(after.cursor).not.toBe(from.cursor)
  const { records, last } = await follow(server, id, (_, record) => record.type === 'bangent_reset', { from })
  expect(records).toEqual([{ type: 'bangent_reset' }])
  expect(from.cursor).toBe(last)
  expect(after.view.messages).toEqual(from.view.messages)
  expect(after.view.resultId).toBe(job.delivery)
  await server.call('POST', `/api/sessions/${id}/result/ack`, { resultId: after.view.resultId })
  expect((await server.snapshot(id)).view.resultId).toBeUndefined()
})

test.each(['unread', 'read'])('a recovered receipt cannot replace a newer %s reply', async state => {
  const { id, job } = await restartAfterAppend()
  const { resultId } = await chat(id, 'another question')
  expect(resultId).toBeString()
  expect(resultId).not.toBe(job.delivery)
  if (state === 'read') {await server.call('POST', `/api/sessions/${id}/result/ack`, { resultId })}
  const before = await server.snapshot(id)
  expect(before.view.resultId).toBe(state === 'read' ? undefined : resultId)
  expect(await tick(job.due)).toBe(true)
  const after = await server.snapshot(id)
  expect(after.view.resultId).toBe(before.view.resultId)
  expect(after.cursor).toBe(before.cursor)
  expect(await notes(id)).toEqual(['Already appended'])
  expect(server.store.followUps.list(id)).toEqual([])
})

test('a crash after Pi appended a note cannot duplicate it, and archiving or deleting cancels remaining work', async () => {
  const { id, job } = await restartAfterAppend()
  const queue = server.store.followUps
  expect(await tick(job.due)).toBe(true)
  expect((await server.snapshot(id)).view.resultId).toBe(job.delivery)
  expect(await notes(id)).toEqual(['Already appended'])
  expect(queue.list(id)).toEqual([])
  queue.add(id, job.plan, job.due)
  await server.call('PATCH', `/api/sessions/${id}`, { archived: true })
  expect(queue.list(id)).toEqual([])
  await server.call('PATCH', `/api/sessions/${id}`, { archived: false })
  queue.add(id, job.plan, job.due)
  await server.call('DELETE', `/api/sessions/${id}`)
  expect(queue.list(id)).toEqual([])
})
