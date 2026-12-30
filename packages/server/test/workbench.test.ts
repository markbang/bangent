import { createClient, paths } from '@bangent/sdk'
import type { FollowUp, FollowUpAction, JsonObject } from '@bangent/sdk'
import { afterEach, expect, test } from 'bun:test'
import { agentDirOf, boot, cleanup, follow, put, settled, tempBase } from './helpers'
import type { Booted } from './helpers'

let server: Booted
const { sessions } = createClient({ baseUrl: 'http://localhost', fetch: (input, init) => server.app.fetch(new Request(input, init)) })
const empty = { waiting: [], followUps: [] }
const digest = { kind: 'digest', daily: '09:00', timeZone: 'UTC', language: 'en' } as const

afterEach(async () => {
  await server?.close()
  cleanup()
})

async function schedule(project: string, title: string, input: JsonObject) {
  const id = await server.session(project)
  await sessions.rename(id, title)
  const from = await server.snapshot(id)
  await sessions.prompt(id, { text: `[[follow_up: ${JSON.stringify(input)}]]`, timeZone: 'Asia/Shanghai' })
  const { view } = await follow(server, id, view => !!view.dialogs.length, { from })
  const dialog = view.dialogs[0]
  expect(dialog.method).toBe('confirm')
  expect((await sessions.workbench(project)).waiting).toEqual([{ sessionId: id, project, title, method: 'confirm', question: dialog.title }])
  await sessions.answer(id, dialog.id, { confirmed: true })
  await follow(server, id, settled, { from })
  await server.pi.hosts.stop(id)
  return id
}

function buryInHistory(cwd: string) {
  const owner = server.store.forOwner(server.ownerId)
  for (let i = 0; i < 31; i++) {owner.prompted(owner.create({ cwd }).id, `Newer chat ${i}`)}
}

const change = (sessionId: string, { id, version }: FollowUp, action: FollowUpAction['action']) =>
  sessions.changeFollowUp(sessionId, { id, version, action })

test('the workspace and exact projects manage cold watches and digests beyond the first rail page, sharing versions with the original chat', async () => {
  const env = { BANGENT_PROVIDER: 'fake', BANGENT_SANDBOX_URL: 'http://sandbox.invalid', BANGENT_SANDBOX_TOKEN: crypto.randomUUID() }
  server = await boot(tempBase(), { env, sandboxFetch: async () => {throw new Error('Unexpected GitHub check')} })
  const first = server.pi.projects.create('发布 + QA')
  const second = server.pi.projects.create('all')
  const pr = await schedule(first.id, 'Review PR', { action: 'ci_until_green', repo: 'team/product', pr: 42 })
  const daily = await schedule(second.id, 'Morning briefing', { action: 'digest', daily: '08:30' })
  const queue = server.store.followUps
  const [watch] = queue.list(pr)
  const [brief] = queue.list(daily)
  queue.add(pr, { kind: 'reminder', language: 'en', text: 'private note', timeZone: 'UTC' }, Date.now())
  queue.add(daily, { kind: 'ci', repo: 'team/once', pr: 10, language: 'en', expires: Date.now() + 60_000 }, Date.now())
  buryInHistory(first.path)
  expect((await sessions.list()).sessions.map(row => row.id)).not.toContain(pr)
  const { followUps, waiting } = await sessions.workbench()
  expect(waiting).toEqual([])
  expect(followUps).toEqual([
    { sessionId: daily, project: second.id, title: 'Morning briefing', kind: 'digest', daily: '08:30', timeZone: 'Asia/Shanghai',
      id: brief.id, version: brief.version, paused: false, actions: ['pause', 'cancel'] },
    { sessionId: pr, project: first.id, title: 'Review PR', kind: 'ci_until_green', repo: 'team/product', pr: 42, expires: watch.due + 86_400_000,
      id: watch.id, version: watch.version, paused: false, actions: ['pause', 'cancel'] },
  ])
  expect(await sessions.workbench(first.id)).toEqual({ waiting: [], followUps: [followUps[1]] })
  expect(await sessions.workbench(second.id)).toEqual({ waiting: [], followUps: [followUps[0]] })
  await expect(change(daily, followUps[1], 'pause')).rejects.toMatchObject({ status: 409 })
  const events = sessions.watchList()
  expect((await events.next()).value).toEqual({ type: 'ready' })
  try {
    for (const loop of followUps) {
      const { sessionId, title, project, actions: _actions, ...item } = loop
      const { items: [paused] } = await change(sessionId, loop, 'pause')
      const update = (await events.next()).value
      expect(update).toMatchObject({ type: 'upsert', session: { id: sessionId } })
      expect(JSON.stringify(update)).not.toContain(paused.version)
      expect(paused).toEqual({ ...item, paused: true, version: expect.any(String) })
      expect(paused.version).not.toBe(item.version)
      expect(await sessions.followUps(sessionId)).toEqual({ items: [paused] })
      expect((await sessions.workbench(project)).followUps).toEqual([{ ...paused, sessionId, title, project, actions: ['resume', 'cancel'] }])
      await expect(change(sessionId, loop, 'cancel')).rejects.toMatchObject({ status: 409 })
      const { items: [resumed] } = await change(sessionId, paused, 'resume')
      expect(resumed.version).not.toBe(paused.version)
      expect((await events.next()).value).toMatchObject({ type: 'upsert', session: { id: sessionId } })
      const [current] = (await sessions.workbench(project)).followUps
      expect(current).toEqual({ ...loop, version: resumed.version })
      expect(await change(sessionId, current, 'cancel')).toEqual({ items: [] })
      expect((await events.next()).value).toMatchObject({ type: 'upsert', session: { id: sessionId } })
      expect(await sessions.workbench(project)).toEqual(empty)
      expect(server.pi.hosts.get(sessionId)).toBeUndefined()
    }
  } finally {await events.return(undefined)}
  expect(await sessions.workbench()).toEqual(empty)
}, 30_000)

test('only the current question title is previewed; answers stay in Pi, including when another question is already waiting', async () => {
  const base = tempBase()
  put(`${agentDirOf(base)}/models.json`, { providers: { openai: { apiKey: 'private-provider-marker' } } })
  put(`${agentDirOf(base)}/extensions/questions.ts`, `export default function (pi) {
    pi.registerCommand('questions', { description: 'Review', handler: async (_args, ctx) => {
      await Promise.all([
        ctx.ui.select('Which release?\\nBearer private-answer', ['private option']),
        ctx.ui.editor('Edit the release notes?', 'private prefill')
      ])
    } })
  }`)
  server = await boot(base)
  const first = server.pi.projects.create('East')
  const other = server.pi.projects.create('West')
  const id = await server.session(first.id)
  await sessions.rename(id, 'Release · private-provider-marker · token="test private-title"')
  await sessions.saveDraft(id, 'private draft')
  const from = await server.snapshot(id)
  const sent = server.prompt(id, '/questions')
  const { view } = await follow(server, id, view => view.dialogs.length === 2, { from })
  buryInHistory(first.path)
  expect((await sessions.list({ scope: first.id })).sessions.map(row => row.id)).not.toContain(id)
  const summary = await sessions.workbench(first.id)
  expect(summary.waiting).toHaveLength(1)
  expect(summary.waiting[0]).toMatchObject({ sessionId: id, project: first.id, title: expect.stringContaining('Release'), method: 'select', question: expect.stringContaining('Which release?') })
  expect(JSON.stringify(summary)).not.toContain('private')
  expect(summary.waiting[0].question).not.toContain('\n')
  expect(await sessions.workbench(other.id)).toEqual(empty)
  expect(await sessions.workbench()).toEqual(summary)
  const events = sessions.watchList()
  expect((await events.next()).value).toEqual({ type: 'ready' })
  try {
    await sessions.answer(id, view.dialogs[0].id, { value: 'private option' })
    expect((await events.next()).value).toMatchObject({ type: 'upsert', session: { id, waiting: true } })
    const next = await sessions.workbench()
    expect(next.waiting).toEqual([{ ...summary.waiting[0], method: 'editor', question: 'Edit the release notes?' }])
    await sessions.setArchived(id, true)
    expect(await sessions.workbench()).toEqual(empty)
    await sessions.setArchived(id, false)
    expect(await sessions.workbench()).toEqual(next)
    await sessions.setShared(id, true)
    expect(await sessions.workbench(first.id)).toEqual(empty)
    await sessions.setShared(id, false)
    await sessions.answer(id, view.dialogs[1].id, { cancelled: true })
    expect((await sent).status).toBe(200)
    expect(await sessions.workbench()).toEqual(empty)
    await expect(sessions.answer(id, view.dialogs[0].id, { cancelled: true })).rejects.toMatchObject({ status: 404 })
  } finally {await events.return(undefined)}
}, 20_000)

test('summaries fail closed for invalid scopes, other accounts, unavailable chats and expired watches; expired jobs remain for delivery', async () => {
  server = await boot(tempBase())
  const { root } = server.pi.projects
  const queue = server.store.followUps
  const now = Date.now()
  const seed = (user = server.ownerId, cwd = root) => {
    const owner = server.store.forOwner(user)
    const { id } = owner.create({ cwd })
    owner.prompted(id, 'Private')
    queue.add(id, digest, now)
    return id
  }
  seed('other')
  seed(server.ownerId, `${root}/missing`)
  const id = seed()
  const [active] = (await sessions.workbench('.')).followUps
  expect(active.sessionId).toBe(id)
  expect((await sessions.workbench()).followUps).toEqual([active])
  const read = await server.request('GET', paths.workbench)
  expect(read.headers.get('cache-control')).toBe('private, no-store')
  const denied = await server.api.fetch(new Request(`http://localhost${paths.workbench}`))
  expect(denied.status).toBe(401)
  expect(denied.headers.get('cache-control')).toBe('private, no-store')
  for (const query of ['?project=', '?project=missing', '?project=..', '?project=.&project=missing', '?scope=missing']) {
    const invalid = await server.request('GET', paths.workbench + query)
    expect(invalid.status).toBe(400)
    expect(await invalid.text()).not.toContain(active.version)
  }
  await sessions.setShared(id, true)
  await sessions.setArchived(seed(), true)
  await sessions.delete(seed())
  await expect(change(id, active, 'pause')).rejects.toMatchObject({ status: 404 })
  const expired = await server.session()
  server.store.forOwner(server.ownerId).prompted(expired, 'Expired')
  queue.add(expired, { kind: 'ci_until_green', repo: 'team/demo', pr: 7, language: 'en', expires: now, notified: [] }, now)
  expect(await sessions.workbench()).toEqual(empty)
  expect(await sessions.workbench('.')).toEqual(empty)
  expect(queue.list(expired)).toHaveLength(1)
  expect(server.pi.hosts.get(expired)).toBeUndefined()
}, 15_000)
