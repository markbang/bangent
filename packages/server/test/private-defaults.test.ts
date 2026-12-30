import { createClient, paths } from '@bangent/sdk'
import type { ProjectDefault, ProjectDefaults } from '@bangent/sdk'
import { afterEach, expect, test } from 'bun:test'
import { assistantText, boot, cleanup, follow, put, settled, tempBase } from './helpers'
import type { Booted } from './helpers'

let server: Booted
afterEach(async () => {
  await server?.close()
  cleanup()
})

const ids = (items: Array<ProjectDefault>) => items.map(item => item.id)
const add = (items: Array<ProjectDefault>, text: string) => ({ action: 'add', confirmed: true, text, expectedIds: ids(items) } as const)
const progress = '进度：已完成设计'
const risk = '风险：印刷延期'

async function weekly(project = 'Atlas', shared = false) {
  const id = await server.session(project)
  if (shared) {expect((await server.call('PATCH', paths.session(id), { shared })).status).toBe(200)}
  expect((await server.prompt(id, `[[weekly]] ${progress}\n${risk}`)).status).toBe(200)
  const from = await server.snapshot(id)
  const { view } = from.view.running || !from.view.messages.length ? await follow(server, id, settled, { from }) : from
  expect(view.messages.filter(message => message.role === 'user')).toHaveLength(1)
  return assistantText(view)
}

test('a direct SDK addition changes a fresh private report, not a shared or unrelated one; edits and removal take effect immediately', async () => {
  server = await boot(tempBase(), { env: { BANGENT_PROVIDER: 'fake' } })
  server.pi.projects.create('Atlas')
  server.pi.projects.create('Other')
  const { sessions } = createClient({ baseUrl: 'http://localhost', fetch: (input, init) => server.app.fetch(new Request(input, init)) })
  const { id } = await sessions.create({ project: 'Atlas' })
  const normal = `${progress}\n${risk}`
  expect(await weekly()).toBe(normal)
  expect(await sessions.projectDefaults(id, 'Atlas')).toEqual({ defaults: [] })
  const { defaults } = await sessions.changeProjectDefault(id, 'Atlas', add([], '  周报先写风险  '))
  expect(defaults).toEqual([{ id: expect.any(String), text: '周报先写风险' }])
  expect(await weekly()).toBe(`${risk}\n${progress}`)
  expect(await weekly('Atlas', true)).toBe(normal)
  expect(await weekly('Other')).toBe(normal)
  const changed = await sessions.changeProjectDefault(id, 'Atlas', {
    action: 'replace', confirmed: true, id: defaults[0].id, text: '周报先写进度', expectedIds: ids(defaults),
  })
  expect(await weekly()).toBe(normal)
  expect(changed.defaults[0].id).not.toBe(defaults[0].id)
  const again = await sessions.changeProjectDefault(id, 'Atlas', {
    action: 'replace', confirmed: true, id: changed.defaults[0].id, text: '周报先写风险',
  })
  expect(await weekly()).toBe(`${risk}\n${progress}`)
  expect(await sessions.changeProjectDefault(id, 'Atlas', {
    action: 'remove', confirmed: true, id: again.defaults[0].id, expectedIds: ids(again.defaults),
  })).toEqual({ defaults: [] })
  expect(await weekly()).toBe(normal)
  expect(server.pi.hosts.get(id)).toBeUndefined()
  expect((await server.snapshot(id)).view.messages).toEqual([])
}, 30_000)

test('a snapshot rejects unrelated changes, two tabs racing for the last slot have one winner and a full list stays editable', async () => {
  server = await boot(tempBase())
  server.pi.projects.create('Atlas')
  const path = paths.projectDefaults(await server.session('Atlas'), 'Atlas')
  const other = paths.projectDefaults(await server.session('Atlas'), 'Atlas')
  const save = async (change: unknown) => {
    const { status, body } = await server.call<ProjectDefaults>('PATCH', path, change)
    expect(status).toBe(200)
    return body.defaults
  }
  let entries: Array<ProjectDefault> = []
  for (let i = 0; i < 9; i++) {
    const text = i ? `测试命令 ${i}` : '📖'.repeat(200)
    entries = await save(add(entries, text))
    expect(entries).toHaveLength(i + 1)
    expect(entries[i].text).toBe(text)
  }
  const current = await save({ action: 'replace', id: entries[1].id, text: '使用公制', confirmed: true })
  const remove = { action: 'remove', id: entries[0].id, expectedIds: ids(entries), confirmed: true }
  for (const stale of [add(entries, '新提议'), remove, { ...remove, action: 'replace', text: '另一提议' }]) {
    expect(await server.call('PATCH', other, stale)).toMatchObject({ status: 409, body: { error: { code: 'project-default-changed' } } })
  }
  expect((await server.call('PATCH', path, add(current, ' 使用公制 '))).status).toBe(400)
  const race = await Promise.all([path, other].map((url, index) => server.call('PATCH', url, add(current, `最后一条 ${index}`))))
  expect(race.map(result => result.status).sort((a, b) => a - b)).toEqual([200, 409])
  const { defaults: full } = (await server.call<ProjectDefaults>('GET', path)).body
  expect(full).toHaveLength(10)
  expect(full.slice(0, 9)).toEqual(current)
  expect(full[9].text).toBe(`最后一条 ${race.findIndex(result => result.status === 200)}`)
  expect(await server.call('PATCH', other, add(full, '第十一条'))).toMatchObject({ status: 409, body: { error: { message: expect.stringContaining('10') } } })
  const revised = await save({ action: 'replace', confirmed: true, text: '使用英文', id: full[0].id, expectedIds: ids(full) })
  expect(revised).toHaveLength(10)
  const available = await save({ ...remove, id: revised[0].id, expectedIds: ids(revised) })
  expect(available).toEqual(full.slice(1))
  expect(await save(add(available, '第十一条'))).toHaveLength(10)
}, 30_000)

test('adding requires an explicit confirmation and observed list, and rejects multiline, invisible or sensitive content without echoing it', async () => {
  server = await boot(tempBase())
  const path = paths.projectDefaults(await server.session(), '.')
  const input = add([], '使用公制')
  for (const body of [{ ...input, id: '' }, { ...input, confirmed: false }, { ...input, confirmed: undefined },
    { ...input, expectedIds: undefined }, { ...input, expectedIds: [null] }, { ...input, text: 12 },
    ...[' ', '\ntext', 'text\t', 'a\nb', 'a\u200bb', 'a\u2028b', 'a\u2029b', '\ufeffa', '📖'.repeat(201)].map(text => ({ ...input, text }))]) {
    expect((await server.call('PATCH', path, body)).status).toBe(400)
  }
  const synthetic = crypto.randomUUID()
  put(`${server.pi.agentDir}/models.json`, { providers: { demo: { apiKey: synthetic } } })
  for (const text of [synthetic, 'Bearer sample', 'api_key=sample', '"password":"sample"', 'sk-synthetic-example', '密钥：示例', 'Authorization: Basic sample']) {
    const response = await server.request('PATCH', path, { ...input, text })
    expect(response.status).toBe(400)
    expect(await response.text()).not.toContain(text)
    expect(server.logs.join('\n')).not.toContain(text)
  }
  expect(await server.call('GET', path)).toEqual({ status: 200, body: { defaults: [] } })
})

test('an addition cannot bypass trust or follow a moved, shared, archived or deleted chat', async () => {
  server = await boot(tempBase())
  const project = server.pi.projects.create('Atlas')
  server.pi.projects.create('Other')
  const id = await server.session('Atlas')
  const path = paths.projectDefaults(id, 'Atlas')
  const input = add([], '周报先写风险')
  const anonymous = { method: 'PATCH', body: JSON.stringify(input) }
  expect((await server.api.request(path, anonymous)).status).toBe(403)
  expect((await server.api.request(path, { ...anonymous, headers: { origin: 'http://localhost' } })).status).toBe(401)
  expect((await server.call('PATCH', paths.projectDefaults(id, 'Other'), input)).status).toBe(409)
  put(`${project.path}/.pi/settings.json`, {})
  expect(await server.call('GET', path)).toMatchObject({ status: 200, body: { trust: { cwd: project.path } } })
  expect(await server.call('PATCH', path, input)).toMatchObject({ status: 409, body: { error: { code: 'trust-required' } } })
  expect((await server.call('POST', paths.trust(id), { project: 'Atlas', choice: 'trust' })).status).toBe(200)
  const trusted = await server.call<ProjectDefaults>('PATCH', path, input)
  expect(trusted.status).toBe(200)
  expect(trusted.body.defaults[0].text).toBe(input.text)
  expect(await server.call('PATCH', path, { action: 'remove', confirmed: true, id: trusted.body.defaults[0].id })).toEqual({ status: 200, body: { defaults: [] } })
  for (const update of [{ shared: true }, { shared: false, archived: true }, { archived: false, project: 'Other' }]) {
    expect((await server.call('PATCH', paths.session(id), update)).status).toBe(200)
    expect((await server.call('PATCH', path, input)).status).toBe(409)
  }
  expect((await server.call('DELETE', paths.session(id))).status).toBe(200)
  expect((await server.call('PATCH', paths.projectDefaults(id, 'Other'), input)).status).toBe(404)
  for (const name of ['Atlas', 'Other']) {
    expect((await server.call('GET', paths.projectDefaults(await server.session(name), name))).body).toEqual({ defaults: [] })
    expect(await weekly(name)).toBe(`${progress}\n${risk}`)
  }
}, 30_000)
