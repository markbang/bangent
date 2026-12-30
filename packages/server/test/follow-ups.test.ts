import type { FollowUpsAnswer, JsonObject } from '@bangent/protocol'
import { Database } from 'bun:sqlite'
import { afterEach, expect, setSystemTime, test } from 'bun:test'
import { nextDaily } from '../../agent/src/follow-ups/time'
import { deliverNext } from '../../agent/src/follow-ups/worker'
import { agentDirOf, assistantText, boot, cleanup, follow, put, settled, tempBase } from './helpers'
import type { Booted } from './helpers'

let server: Booted
afterEach(async () => {
  setSystemTime()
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
  await server.call('PATCH', `/api/sessions/${other}`, { title: '会场选择' })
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
  expect(await notes(id)).toEqual(['项目日报\n会场选择\n选址杭州'])
  expect(view.messages.at(-1)).toMatchObject({ role: 'custom', details: { delivery: job.delivery, digest: [other] } })
  const [next] = server.store.followUps.list(id)
  expect(next.due).toBe(job.due + 86_400_000)
  expect(next.delivery).not.toBe(job.delivery)
  expect(assistantText(await chat(id, { action: 'list' }))).toContain(job.id)
  expect(assistantText(await chat(other, { action: 'list' }))).not.toContain(job.id)
  await chat(id, { action: 'cancel', id: job.id }, true)
  expect(await tick(next.due)).toBe(false)
}, 30_000)

type Item = { id: string; version: string; paused: boolean }
const controls = (id: string) => `/api/sessions/${id}/follow-ups`
const update = (session: string, { id, version }: Item, action: string) =>
  server.call<FollowUpsAnswer>('POST', controls(session), { id, version, action })

test('an overdue project digest stays silent across pause and restart, then resumes on its next local date only', async () => {
  const base = tempBase()
  server = await boot(base)
  const id = await server.session()
  await chat(id, 'daily summary')
  const answer = (await server.snapshot(id)).view.resultId
  await server.call('POST', `/api/sessions/${id}/result/ack`, { resultId: answer })
  const plan = { kind: 'digest', language: 'en', daily: '08:30', timeZone: 'Asia/Kathmandu' } as const
  const old = nextDaily(Date.now() - 3 * 86_400_000, plan.daily, plan.timeZone)
  server.store.followUps.add(id, plan, old)
  const [job] = server.store.followUps.list(id)
  const paused = await update(id, job, 'pause')
  expect(paused.status).toBe(200)
  const [item] = paused.body.items
  expect(item).toEqual({ id: job.id, version: expect.any(String), paused: true, kind: 'digest', daily: plan.daily, timeZone: plan.timeZone })
  expect(item.version).not.toBe(job.delivery)
  expect((await update(id, job, 'resume')).status).toBe(409)
  expect((await update(id, item, 'pause')).status).toBe(409)
  await server.close()
  server = await boot(base)
  expect((await server.call('GET', controls(id))).body).toEqual(paused.body)
  expect(await tick(old)).toBe(false)
  expect(await tick(old + 86_400_000)).toBe(false)
  expect(await tick(Date.now())).toBe(false)
  expect(server.pi.hosts.get(id)).toBeUndefined()
  const before = Date.now()
  const resumed = await update(id, item, 'resume')
  expect(resumed.status).toBe(200)
  expect(resumed.body.items[0].paused).toBe(false)
  const [next] = server.store.followUps.list(id)
  expect(next.due).toBeGreaterThan(before)
  expect([before, Date.now()].map(now => nextDaily(now, plan.daily, plan.timeZone))).toContain(next.due)
  expect(await tick(next.due - 1)).toBe(false)
  const from = await server.snapshot(id)
  expect(from.view.resultId).toBeUndefined()
  expect(await notes(id)).toEqual([])
  expect(await tick(next.due)).toBe(true)
  expect(await server.snapshot(id)).toEqual(from)
  expect(await notes(id)).toEqual([])
  const [advanced] = server.store.followUps.list(id)
  expect(advanced.due).toBe(nextDaily(next.due, plan.daily, plan.timeZone))
  expect(await tick(next.due + 120_000)).toBe(false)
  const cancelled = await update(id, resumed.body.items[0], 'cancel')
  expect(cancelled).toEqual({ status: 200, body: { items: [] } })
  expect(await tick(next.due + 86_400_000)).toBe(false)
  expect((await update(id, item, 'resume')).status).toBe(409)
}, 20_000)

const daily = { kind: 'digest', daily: '07:00', language: 'en', timeZone: 'UTC' } as const

test('a retimed digest remembers Pi entries, not just chat, text or millisecond, across pauses and restarts', async () => {
  const base = tempBase()
  server = await boot(base)
  const id = await server.session()
  const source = await server.session()
  await chat(id, 'daily updates')
  const at = Date.now() + 60_000
  setSystemTime(at)
  await chat(source, '[[echo]] open')
  await server.call('PATCH', `/api/sessions/${source}`, { title: 'Release' })
  const digest = server.store.followUps.add(id, daily, at)
  await tick(at)
  const note = 'Project digest\nRelease\nopen'
  expect(await notes(id)).toEqual([note])
  await chat(id, { action: 'digest', id: digest, daily: '08:30' }, true)
  const [changed] = server.store.followUps.list(id)
  expect(changed.id).toBe(digest)
  expect(changed.due).toBe(nextDaily(at, '08:30', 'UTC'))
  const paused = await update(id, changed, 'pause')
  await server.close()
  server = await boot(base)
  expect(await tick(changed.due)).toBe(false)
  expect((await update(id, paused.body.items[0], 'resume')).status).toBe(200)
  const before = await server.snapshot(id)
  expect(await tick(changed.due)).toBe(true)
  expect(await server.snapshot(id)).toEqual(before)
  // A second Pi entry with identical text and time is a new reply, not a replay.
  await chat(source, '[[echo]] open')
  await chat(id, { action: 'digest', id: digest, daily: '09:30' }, true)
  expect(await tick(nextDaily(at, '09:30', 'UTC'))).toBe(true)
  expect(await notes(id)).toEqual([note, note])
}, 30_000)

async function interruptTranscript(id: string, fault: 'missing' | 'malformed' | 'encoding') {
  const path = server.store.forOwner(server.ownerId).get(id)?.piSessionFile
  if (!path) {throw new Error('Expected a saved Pi transcript')}
  const saved = await Bun.file(path).text()
  if (fault === 'missing') {await Bun.file(path).delete()}
  else if (fault === 'encoding') {
    const broken = Buffer.from(saved)
    const at = broken.lastIndexOf('venue confirmed')
    expect(at).toBeGreaterThan(0)
    broken[at] = 0xff
    await Bun.write(path, broken)
  } else {
    const broken = saved.split('\n').map(line => line.includes('"role":"assistant"') ? line.slice(0, -1) : line).join('\n')
    expect(broken).not.toBe(saved)
    await Bun.write(path, broken)
  }
  return () => Bun.write(path, saved)
}

const day = 86_400_000
const morning = Date.UTC(2026, 11, 30, 7)

test.each(['missing', 'malformed', 'encoding'] as const)('a transcript fault (%s) keeps the original digest window through a retry and restart', async fault => {
  setSystemTime(morning)
  const base = tempBase()
  server = await boot(base)
  const id = await server.session()
  const source = await server.session()
  const peer = fault === 'malformed' ? await server.session() : undefined
  setSystemTime(morning + 1000)
  await chat(id, { action: 'digest', daily: '07:00', timeZone: 'UTC' }, true)
  if (peer) {
    await chat(peer, '[[echo]] already sent')
    expect(await tick(morning + day)).toBe(true)
    expect(await notes(id)).toEqual([expect.stringContaining('already sent')])
    setSystemTime(morning + day + 1000)
  }
  const answer = await chat(source, '[[echo]] venue confirmed')
  const at = answer.messages.find(message => message.role === 'assistant')?.timestamp
  expect(at).toBeGreaterThanOrEqual(server.store.forOwner(server.ownerId).get(source)!.createdAt)
  await server.call('PATCH', `/api/sessions/${source}`, { title: 'Venue' })
  const restore = await interruptTranscript(source, fault)
  const [job] = server.store.followUps.list(id)
  const before = await server.snapshot(id)
  const previous = await notes(id)
  expect(await tick(job.due)).toBe(true)
  expect(await server.snapshot(id)).toEqual(before)
  const [retry] = server.store.followUps.list(id)
  expect(retry.due).toBe(job.due)
  expect(retry.delivery).toBe(job.delivery)
  expect(retry.plan).toMatchObject(job.plan)
  if (!peer) {expect(retry.plan).not.toHaveProperty('checked')}
  expect(retry.ready).toBeGreaterThan(job.due + 1000)
  expect(retry.ready).toBeLessThan(job.due + day)
  expect(await tick(retry.ready - 1)).toBe(false)
  await server.close()
  await restore()
  server = await boot(base)
  expect(await tick(retry.ready)).toBe(true)
  expect((await server.snapshot(id)).view.resultId).toBe(job.delivery)
  const expected = [...previous, 'Project digest\nVenue\nvenue confirmed']
  expect(await notes(id)).toEqual(expected)
  const [next] = server.store.followUps.list(id)
  expect(next.plan).toMatchObject({ checked: job.due })
  expect(next.due).toBe(job.due + day)
  expect(await tick(next.due)).toBe(true)
  expect(await notes(id)).toEqual(expected)
}, 30_000)

async function interruptReceipt(base: string, due: number) {
  const db = new Database(`${base}/data/bangent.sqlite`)
  try {
    db.exec(`CREATE TRIGGER interrupt_receipt BEFORE UPDATE OF delivery ON follow_ups BEGIN SELECT RAISE(ABORT, 'receipt interrupted'); END`)
    await expect(tick(due)).rejects.toThrow('receipt interrupted')
    db.exec('DROP TRIGGER interrupt_receipt')
  } finally {db.close()}
}

test.each(['normal', 'interrupted'])('a partial digest delivers each source once across restart (%s receipt)', async receipt => {
  setSystemTime(morning)
  const base = tempBase()
  server = await boot(base)
  const id = await server.session()
  const first = await server.session()
  const delayed = await server.session()
  setSystemTime(morning + 1000)
  await chat(id, { action: 'digest', daily: '07:00', timeZone: 'UTC' }, true)
  await chat(first, '[[echo]] schedule ready')
  await chat(delayed, '[[echo]] venue ready')
  await server.call('PATCH', `/api/sessions/${first}`, { title: 'Schedule' })
  await server.call('PATCH', `/api/sessions/${delayed}`, { title: 'Venue' })
  const restore = await interruptTranscript(delayed, 'malformed')
  const [job] = server.store.followUps.list(id)
  if (receipt === 'interrupted') {await interruptReceipt(base, job.due)}
  else {expect(await tick(job.due)).toBe(true)}
  const firstNote = 'Project digest\nSchedule\nschedule ready'
  expect(await notes(id)).toEqual([firstNote])
  await server.close()
  await restore()
  server = await boot(base)
  if (receipt === 'interrupted') {expect(await tick(job.due + 60_000)).toBe(true)}
  const [next] = server.store.followUps.list(id)
  expect(next.plan).toMatchObject({ checked: job.due, cursor: [{ session: first }] })
  expect(next.due).toBe(job.due + day)
  expect((await server.snapshot(id)).view.resultId).toBe(job.delivery)
  expect(await tick(next.due)).toBe(true)
  const expected = [firstNote, 'Project digest\nVenue\nvenue ready']
  expect(await notes(id)).toEqual(expected)
  expect((await server.snapshot(id)).view.messages.at(-1)).toMatchObject({ details: { delivery: next.delivery, digest: [delayed] } })
  expect(await tick(next.due + day)).toBe(true)
  expect(await notes(id)).toEqual(expected)
}, 30_000)

test('unreadable sources outside the private idle set, including one archived mid-read, do not defer an empty day', async () => {
  setSystemTime(morning)
  server = await boot(tempBase())
  const id = await server.session()
  const peer = await server.session()
  const moving = await server.session()
  const shared = await server.session()
  setSystemTime(morning + 1000)
  await chat(id, 'daily updates')
  await chat(peer, '[[echo]] yesterday')
  await chat(moving, '[[echo]] private')
  await chat(shared, '[[echo]] public')
  expect((await server.call('PATCH', `/api/sessions/${shared}`, { shared: true })).status).toBe(200)
  await interruptTranscript(shared, 'missing')
  await interruptTranscript(moving, 'missing')
  const redact = server.pi.redact
  const owner = server.store.forOwner(server.ownerId)
  server.pi.redact = text => {
    if (text === 'yesterday') {owner.setArchived(moving, true)}
    return redact(text)
  }
  const due = morning + 2 * day
  server.store.followUps.add(id, daily, due)
  const before = await server.snapshot(id)
  expect(await tick(due)).toBe(true)
  expect(owner.get(moving)?.archived).toBe(true)
  expect(await server.snapshot(id)).toEqual(before)
  expect(server.store.followUps.list(id)).toMatchObject([{ due: due + day, ready: due + day, plan: { checked: due } }])
  expect(await tick(due + 120_000)).toBe(false)
}, 20_000)

test.each(['unchanged', 'updated', 'paused'])('an interrupted digest receipt recovers once with the source or schedule %s', async state => {
  const base = tempBase()
  server = await boot(base)
  const id = await server.session()
  const source = await server.session()
  await chat(id, 'project news')
  await chat(source, '[[echo]] planning')
  await server.call('PATCH', `/api/sessions/${source}`, { title: 'Workshop' })
  const due = Date.now()
  server.store.followUps.add(id, daily, due)
  const [job] = server.store.followUps.list(id)
  await interruptReceipt(base, due)
  await server.close()
  server = await boot(base)
  if (state === 'updated') {await chat(source, '[[echo]] confirmed')}
  if (state === 'paused') {
    const paused = await update(id, job, 'pause')
    expect(await tick(due + 60_000)).toBe(false)
    expect((await update(id, paused.body.items[0], 'resume')).status).toBe(200)
  } else {
    expect(await tick(due + 60_000)).toBe(true)
    expect((await server.snapshot(id)).view.resultId).toBe(job.delivery)
  }
  const first = 'Project digest\nWorkshop\nplanning'
  expect(await notes(id)).toEqual([first])
  const [next] = server.store.followUps.list(id)
  expect(await tick(next.due)).toBe(true)
  expect(await notes(id)).toEqual(state === 'updated' ? [first, 'Project digest\nWorkshop\nconfirmed'] : [first])
}, 30_000)

test('two digest schedules in one project each receive their own copy and never quote a digest', async () => {
  server = await boot(tempBase())
  const first = await server.session()
  const second = await server.session()
  const source = await server.session()
  await chat(first, '[[echo]] one')
  await chat(second, '[[echo]] two')
  await chat(source, '[[echo]] fresh progress')
  const due = Date.now()
  server.store.followUps.add(first, daily, due)
  server.store.followUps.add(second, daily, due)
  expect(await tick(due)).toBe(true)
  expect(await tick(due)).toBe(true)
  for (const id of [first, second]) {
    const message = (await server.snapshot(id)).view.messages.at(-1)
    expect(message).toMatchObject({ role: 'custom', details: { digest: expect.arrayContaining([source]) } })
    expect(await notes(id)).toEqual([expect.stringContaining('fresh progress')])
    expect(JSON.stringify(message).match(/Project digest/g)).toHaveLength(1)
  }
}, 20_000)

test('a long local day includes a reply just after yesterday’s check, even after a silent day', async () => {
  server = await boot(tempBase())
  const id = await server.session()
  const source = await server.session()
  await chat(id, 'daily updates')
  const due = Date.now() + 60_000
  server.store.followUps.add(id, daily, due)
  await tick(due)
  setSystemTime(due + 1)
  await chat(source, '[[echo]] latest')
  await tick(due + 25 * 3_600_000)
  expect(await notes(id)).toEqual([expect.stringContaining('latest')])
}, 20_000)

test('digest lines redact private values, never carry injected line breaks and stay out of public and model views', async () => {
  const base = tempBase()
  const marker = 'synthetic-provider-marker'
  put(`${agentDirOf(base)}/models.json`, { providers: { openai: { apiKey: marker } } })
  server = await boot(base)
  const id = await server.session()
  const source = await server.session()
  await chat(id, 'updates')
  await chat(source, `[[echo]] north\n${marker} token=example`)
  await server.call('PATCH', `/api/sessions/${source}`, { title: `Venue\n${marker}\u202e <a>` })
  const due = Date.now()
  server.store.followUps.add(id, daily, due)
  await tick(due)
  expect(await notes(id)).toEqual(['Project digest\nVenue [redacted] <a>\nnorth [redacted] [redacted]'])
  await server.call('PATCH', `/api/sessions/${source}`, { archived: true })
  expect(assistantText(await chat(id, '[[recall]]'))).not.toMatch(/Project digest|Venue|north/)
  await server.call('PATCH', `/api/sessions/${id}`, { shared: true })
  const shared = async () => {
    const answer = await server.api.fetch(new Request(`http://localhost/api/shared/sessions/${id}`))
    expect(answer.status).toBe(200)
    const body = await answer.text()
    expect(body).toContain('updates')
    expect(body).not.toMatch(/Project digest|Venue|north/)
    expect(body).not.toContain(source)
  }
  await shared()
  await server.close()
  server = await boot(base)
  await shared()
}, 30_000)

test('a pending Pi confirmation cannot override a newer pause and resume in the same chat', async () => {
  server = await boot(tempBase())
  const id = await server.session()
  await chat(id, { action: 'digest', daily: '09:00', language: 'zh' }, true)
  const [job] = server.store.followUps.list(id)
  const from = await server.snapshot(id)
  await server.prompt(id, `[[follow_up: ${JSON.stringify({ action: 'cancel', id: job.id })}]]`)
  const wait = await follow(server, id, view => !!view.dialogs.length, { from })
  const dialog = wait.view.dialogs[0]
  expect(dialog.method).toBe('confirm')
  const paused = await update(id, job, 'pause')
  const resumed = await update(id, paused.body.items[0], 'resume')
  expect(resumed.status).toBe(200)
  expect(resumed.body.items[0].version).not.toBe(job.version)
  expect((await server.call('POST', `/api/sessions/${id}/ui/${dialog.id}`, { confirmed: true })).status).toBe(200)
  const after = await follow(server, id, settled, { from })
  expect(assistantText(after.view)).toContain('Follow-up changed or ended')
  expect((await server.call('GET', controls(id))).body).toEqual(resumed.body)
}, 20_000)

test('private controls deny unauthenticated, cross-origin, wrong-chat and stale writes and never include one-shot schedules', async () => {
  server = await boot(tempBase())
  const id = await server.session()
  const other = await server.session()
  await chat(id, reminder, true)
  await chat(other, 'another private chat')
  const [one] = server.store.followUps.list(id)
  expect((await server.call('GET', controls(id))).body).toEqual({ items: [] })
  expect((await update(id, one, 'cancel')).status).toBe(409)
  expect(assistantText(await chat(id, { action: 'pause', id: one.id }))).toContain('cannot be changed')
  await chat(id, { action: 'digest', daily: '12:30' }, true)
  const read = await server.request('GET', controls(id))
  expect(read.status).toBe(200)
  expect(read.headers.get('cache-control')).toBe('private, no-store')
  const { items } = (await server.call<{ items: Array<Item> }>('GET', controls(id))).body
  expect(items).toHaveLength(1)
  const item = items[0]
  const action = { id: item.id, version: item.version, action: 'pause' }
  const publicRead = await server.api.fetch(new Request(`http://localhost${controls(id)}`))
  expect(publicRead.status).toBe(401)
  expect(publicRead.headers.get('cache-control')).toBe('private, no-store')
  expect((await server.request('POST', controls(id), action, { origin: 'https://other.example' })).status).toBe(403)
  expect((await server.call('POST', controls(id), { ...action, confirmed: false })).status).toBe(400)
  expect((await server.call('POST', controls(id), { ...action, action: 'delete' })).status).toBe(400)
  expect((await update(other, item, 'cancel')).status).toBe(409)
  const attempts = await Promise.all([update(id, item, 'pause'), update(id, item, 'pause')])
  expect(attempts.map(response => response.status).sort((a, b) => a - b)).toEqual([200, 409])
  expect(server.store.followUps.list(id)).toHaveLength(2)
  await server.call('PATCH', `/api/sessions/${id}`, { shared: true })
  expect((await server.call('GET', controls(id))).status).toBe(404)
  expect((await update(id, item, 'resume')).status).toBe(404)
  const shared = await server.api.fetch(new Request(`http://localhost/api/shared/sessions/${id}`))
  expect(await shared.text()).not.toContain(item.version)
  await server.call('PATCH', `/api/sessions/${id}`, { shared: false, archived: true })
  expect((await server.call('GET', controls(id))).status).toBe(404)
  await server.call('PATCH', `/api/sessions/${id}`, { archived: false })
  expect((await server.call('GET', controls(id))).body).toEqual({ items: [] })
  await server.call('DELETE', `/api/sessions/${id}`)
  expect((await update(id, item, 'resume')).status).toBe(404)
}, 20_000)

test('v20 schedules keep the watch deadline, notified head and in-flight lease on upgrade', async () => {
  const base = tempBase()
  server = await boot(base)
  const id = await server.session()
  await chat(id, 'watch this')
  const head = 'a'.repeat(40)
  const now = Date.now()
  const expires = now + 86_400_000
  const queue = server.store.followUps
  queue.add(id, { kind: 'ci_until_green', repo: 'demo/app', pr: 2, expires, notified: [head], language: 'en' }, now)
  queue.add(id, { kind: 'digest', daily: '09:00', timeZone: 'UTC', language: 'en' }, expires + 1)
  const [leased, daily] = queue.list(id)
  expect(queue.claim(now)?.id).toBe(leased.id)
  await server.close()
  const db = new Database(`${base}/data/bangent.sqlite`)
  try {
    db.exec(`ALTER TABLE follow_ups DROP COLUMN prepared;
      ALTER TABLE follow_ups DROP COLUMN paused;
      ALTER TABLE follow_ups DROP COLUMN version;
      PRAGMA user_version = 20;`)
  } finally {db.close()}
  server = await boot(base)
  const { items } = (await server.call<FollowUpsAnswer>('GET', controls(id))).body
  expect(items).toEqual([
    { id: leased.id, version: expect.any(String), paused: false, kind: 'ci_until_green', repo: 'demo/app', pr: 2, expires },
    { id: daily.id, version: expect.any(String), paused: false, kind: 'digest', daily: '09:00', timeZone: 'UTC' },
  ])
  expect(items[0].version).not.toBe(items[1].version)
  expect(items[0].version).not.toBe(leased.delivery)
  expect(await tick(now + 59_999)).toBe(false)
  server.pi.followUp.required = async () => ({ head, state: 'failed', failures: [{ name: 'unit' }] })
  expect(await tick(now + 60_000)).toBe(true)
  expect(await notes(id)).toEqual([])
  expect((await update(id, items[0], 'pause')).status).toBe(200)
  expect(await tick(expires)).toBe(false)
}, 20_000)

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
