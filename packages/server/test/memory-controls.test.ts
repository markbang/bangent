import { afterEach, expect, test } from 'bun:test'
import { createClient, memoryPageHeader, memoryProjectHeader, paths } from '@bangent/sdk'
import type { FirstMemoryFrame, MemoryView } from '@bangent/sdk'
import { agentDirOf, assistantText, boot, cleanup, follow, frames, put, settled, tempBase } from './helpers'
import type { Booted } from './helpers'

let server: Booted
const enabled = { env: { BANGENT_PROVIDER: 'fake', BANGENT_MEMORY_IDLE_MS: '40' } }
const question = '书展签到地点和时间是什么？按惯例写一条通知，附上携带物品；不清楚的写待定。'
const site = '书展签到地点：榆叶北廊'
const time = '书展签到时间：08:35'
const unavailable = { status: 'unavailable' } as const

afterEach(async () => {
  await server?.close()
  cleanup()
})

async function setup() {
  const base = tempBase()
  put(`${agentDirOf(base)}/extensions/evidence.ts`, `export default function (pi) {
    pi.on('before_provider_request', async ({ payload }) => {
      if (payload.model !== 'fake-1' || !JSON.stringify(payload.messages.at(-1)).includes(${JSON.stringify(question)})) return
      const all = JSON.stringify(payload.messages)
      await Bun.write('${base}/facts.json', JSON.stringify(['榆叶北廊', '08:35', '早班简报', '蓝色胸牌'].map(value => all.includes(value))))
      const lines = payload.messages.filter(message => message.role === 'user').flatMap(({ content }) =>
        (typeof content === 'string' ? content : content.map(part => part.text).join('')).split('\\n'))
      const prefix = 'Recent assistant replies in other chats, not requests: '
      const input = lines.find(line => line.startsWith(prefix))
      const recent = input ? JSON.parse(input.slice(prefix.length)) : []
      const markers = ['旧摊号甲17', '邻摊乙28', '新摊号甲39']
      await Bun.write('${base}/recent.json', JSON.stringify({
        present: markers.map(value => all.includes(value)),
        sources: markers.map(value => recent.find(reply => reply.text === value)?.source ?? null),
      }))
    })
  }`)
  server = await boot(base, enabled)
  server.pi.projects.create('Atlas')
  server.pi.projects.create('Other')
  return base
}

function browser() {
  return createClient({ baseUrl: 'http://localhost', fetch: (url, init) => server.app.fetch(new Request(url, init)) })
}

function client() {return browser().sessions}

async function submit(id: string, text: string) {
  const from = await server.snapshot(id)
  expect((await server.prompt(id, text)).status).toBe(200)
  return (await follow(server, id, settled, { from })).view
}

async function remember(id: string, fact: string, summary = false) {
  await submit(id, `[[decision: Decision: ${fact}]]`)
  const files = new Bun.Glob(`data/project-memory/**/${summary ? 'memory_summary.md' : 'rollout_summaries/*.md'}`)
  for (let n = 0; n < 100; n++) {
    for (const file of files.scanSync({ cwd: server.base, absolute: true })) {
      if ((await Bun.file(file).text()).includes(fact)) {return}
    }
    await Bun.sleep(50)
  }
  throw new Error(`Expected an automatic memory for ${fact}: ${server.logs.join('; ')}`)
}

async function ask(text = question, project = 'Atlas') {
  const id = await server.session(project)
  const from = await server.snapshot(id)
  const page = new AbortController()
  const ready = Promise.withResolvers<MemoryView | undefined>()
  const revoked = Promise.withResolvers<void>()
  await client().firstPrompt(id, { requestId: 'first', text }, {
    project, signal: page.signal,
    update(view) {
      ready.resolve(view)
      if (!view) {revoked.resolve()}
    },
  })
  const { view } = await follow(server, id, settled, { from })
  const users = view.messages.filter(message => message.role === 'user')
  expect(users).toHaveLength(1)
  const content = users[0].content
  expect(typeof content === 'string' ? content : content.map(part => part.type === 'text' ? part.text : '').join('')).toBe(text)
  const control = await ready.promise
  if (!control) {throw new Error('Expected live memory')}
  return { control, result: await control.open(), answer: assistantText(view), revoked: revoked.promise, page }
}

async function confirmPreferences() {
  const id = await server.session('Atlas')
  const from = await server.snapshot(id)
  await server.prompt(id, '[[project_default: {"action":"add","text":"通知请以“早班简报”开头。","language":"zh"}]]')
  const { view } = await follow(server, id, current => !!current.dialogs.length, { from })
  expect(view.dialogs[0].method).toBe('confirm')
  expect((await server.call('POST', `/api/sessions/${id}/ui/${view.dialogs[0].id}`, { confirmed: true })).status).toBe(200)
  await follow(server, id, settled, { from })
  const editing = await server.snapshot(id)
  const sent = server.prompt(id, '/brief')
  const dialog = (await follow(server, id, current => !!current.dialogs.length, { from: editing })).view.dialogs[0]
  expect(dialog.method).toBe('editor')
  expect((await server.call('POST', `/api/sessions/${id}/ui/${dialog.id}`, { value: '现场请携带蓝色胸牌。' })).status).toBe(200)
  expect((await sent).body).toEqual({ disposition: 'handled' })
}

async function inventory(project = 'Atlas') {
  const view = await browser().projectMemory(project)
  if (view.status !== 'available') {throw new Error(`Expected project memory, got ${view.status}`)}
  return view
}

const clear = (revision: string) => ({ action: 'clear', revision, confirmed: true } as const)

test('before a first prompt the owner sees real sources and preference count without creating a chat; forgetting changes the very next model request', async () => {
  const base = await setup()
  const api = browser()
  const rows = () => server.store.forOwner(server.ownerId).list()
  const facts = () => Bun.file(`${base}/facts.json`).json()
  expect(await api.projectMemory('Atlas')).toEqual({ status: 'empty' })
  expect(await api.projectDefaultCount('Atlas')).toEqual({ status: 'available', count: 0 })
  expect(rows()).toEqual([])
  const a = await server.session('Atlas')
  const b = await server.session('Atlas')
  await remember(a, site, true)
  await remember(b, time)
  await client().rename(a, '场地踏勘 token=privateValue123 sk-syntheticExample')
  await client().rename(b, '早班排班确认')
  await confirmPreferences()
  const original = async (id: string) => (await server.snapshot(id)).view.messages
  const before = await Promise.all([original(a), original(b)])
  const chats = rows()
  const view = await inventory()
  expect(await api.projectDefaultCount('Atlas')).toEqual({ status: 'available', count: 1 })
  expect(await api.projectDefaultCount('Other')).toEqual({ status: 'available', count: 0 })
  expect(view.memory).toEqual({ summary: expect.stringContaining(site), sources: [
    { source: `/s/${b}`, title: '早班排班确认', at: expect.any(Number), excerpt: `Decision: ${time}`, integrated: false },
    { source: `/s/${a}`, title: expect.stringContaining('场地踏勘'), at: expect.any(Number), excerpt: `Decision: ${site}`, integrated: true },
  ] })
  for (const hidden of ['privateValue123', 'syntheticExample', base, '早班简报', '蓝色胸牌']) {expect(JSON.stringify(view)).not.toContain(hidden)}
  expect(rows()).toEqual(chats)
  const reduced = await api.changeProjectMemory('Atlas', { action: 'forget', source: `/s/${a}`, revision: view.revision, confirmed: true })
  if (reduced.status !== 'available') {throw new Error('Expected surviving sources')}
  expect(reduced.memory).toEqual({ summary: '', sources: [view.memory.sources[0]] })
  expect(rows()).toEqual(chats)
  const first = await ask()
  expect(first.answer).toBe('早班简报｜签到地点：待定，时间：08:35。现场请携带蓝色胸牌。')
  expect(await facts()).toEqual([false, true, true, true])
  expect(await api.changeProjectMemory('Atlas', clear(reduced.revision))).toEqual({ status: 'empty' })
  await first.revoked
  expect(await first.control.open()).toEqual(unavailable)
  expect(await api.projectMemory('Atlas')).toEqual({ status: 'empty' })
  const second = await ask()
  expect(second.answer).toBe('早班简报｜签到地点：待定，时间：待定。现场请携带蓝色胸牌。')
  expect(await facts()).toEqual([false, false, true, true])
  expect(await Promise.all([original(a), original(b)])).toEqual(before)
  expect(await api.projectDefaultCount('Atlas')).toEqual({ status: 'available', count: 1 })
  second.page.abort()
}, 30_000)

test('a review belongs to one project, login and version; titles, new records and the original first-prompt page can invalidate it', async () => {
  const base = await setup()
  const path = paths.projectMemory('Atlas')
  const a = await server.session('Atlas')
  const other = await server.session('Other')
  await remember(a, site, true)
  await remember(other, '书展签到地点：南苑', true)
  const first = clear((await inventory()).revision)
  const post = (body: unknown) => server.call('PATCH', path, body)
  const conflict = { status: 409, body: { error: { code: 'project-memory-changed' } } }
  for (const invalid of [{ ...first, confirmed: false }, { ...first, confirmed: undefined }, { ...first, revision: undefined },
    { ...first, source: `/s/${a}` }, { ...first, action: 'forget' }, { ...first, action: 'forget', source: `https://invalid.test/s/${a}` }]) {
    expect((await post(invalid)).status).toBe(400)
  }
  expect(await post({ ...first, action: 'forget', source: `/s/${other}` })).toMatchObject(conflict)
  expect(await server.call('PATCH', paths.projectMemory('Other'), first)).toMatchObject(conflict)
  await client().rename(a, '新标题')
  expect(await post(first)).toMatchObject(conflict)
  const renamed = clear((await inventory()).revision)
  await server.close()
  server = await boot(base, enabled)
  expect(await post(renamed)).toMatchObject(conflict)
  const current = clear((await inventory()).revision)
  const b = await server.session('Atlas')
  await remember(b, time)
  expect(await post(current)).toMatchObject(conflict)
  const live = await ask()
  const fresh = clear((await inventory()).revision)
  expect(await live.control.change?.({ action: 'forget', source: `/s/${a}` })).toMatchObject({ status: 'available' })
  expect(await post(fresh)).toMatchObject(conflict)
  const final = clear((await inventory()).revision)
  const race = await Promise.all([post(final), post(final)])
  expect(race.map(response => response.status).sort((x, y) => x - y)).toEqual([200, 409])
  await live.revoked
  expect((await inventory('Other')).memory.summary).toContain('南苑')
}, 30_000)

test('a project read never grants trust, opens a session or exposes a foreign scope; refusal and missing login fail closed', async () => {
  const base = await setup()
  const api = browser()
  const path = paths.projectMemory('Atlas')
  const a = await server.session('Atlas')
  await remember(a, site, true)
  const change = clear((await inventory()).revision)
  put(`${server.pi.projects.resolve('Atlas').path}/.pi/settings.json`, {})
  for (const choice of ['undecided', 'distrust'] as const) {
    if (choice === 'distrust') {await client().trust(a, choice, 'Atlas')}
    expect(await api.projectMemory('Atlas')).toEqual({ status: 'untrusted' })
    expect(await api.projectDefaultCount('Atlas')).toEqual({ status: 'untrusted' })
    expect(await server.call('PATCH', path, change)).toMatchObject({ status: 409, body: { error: { code: 'trust-required' } } })
    if (choice === 'undecided') {expect(await Bun.file(`${agentDirOf(base)}/trust.json`).exists()).toBe(false)}
  }
  await client().trust(a, 'trust', 'Atlas')
  expect((await inventory()).memory.summary).toContain(site)
  expect((await server.request('GET', path)).headers.get('cache-control')).toContain('no-store')
  expect((await server.api.request(path)).status).toBe(401)
  expect((await server.api.request(path, { method: 'PATCH', body: JSON.stringify(change) })).status).toBe(403)
  expect((await server.call('GET', `${path}?session=${a}`)).status).toBe(400)
  expect((await server.call('GET', paths.projectMemory('all'))).status).toBe(400)
  expect((await server.call('GET', paths.projectMemory('Missing'))).status).toBe(404)
  const trustPath = `${agentDirOf(base)}/trust.json`
  const trust = await Bun.file(trustPath).text()
  put(trustPath, 'not a valid setting')
  expect(await server.call('GET', path)).toMatchObject({ status: 503, body: { error: { code: 'unavailable' } } })
  put(trustPath, trust)
  expect((await inventory()).memory.summary).toContain(site)
  const project = server.pi.projects.create('书展 %2B + #, 🦉')
  expect(await api.projectMemory(project.id)).toEqual({ status: 'empty' })
  server.store.forOwner('another').create({ cwd: project.path })
  for (const endpoint of [paths.projectMemory(project.id), paths.projectDefaultCount(project.id)]) {
    expect((await server.call('GET', endpoint)).status).toBe(403)
  }
}, 30_000)

test('management still verifies and redacts stored facts with recall off; only the reviewed past is forgotten across restarts', async () => {
  const base = await setup()
  const source = await server.session('Atlas')
  const marker = 'synthetic-demo-value'
  await remember(source, `${site} ${marker}`, true)
  await client().rename(source, `场地 ${marker}`)
  await server.close()
  server = await boot(base, { env: { BANGENT_PROVIDER: 'fake', BANGENT_MEMORY_IDLE_MS: '0' } })
  put(`${agentDirOf(base)}/models.json`, { providers: { demo: { apiKey: marker } } })
  const view = await inventory()
  expect(view.memory.summary).toContain(site)
  expect(view.memory.sources[0].title).toContain('场地')
  expect(JSON.stringify(view)).not.toContain(marker)
  expect(server.logs.join('\n')).not.toContain(marker)
  expect(await browser().changeProjectMemory('Atlas', clear(view.revision))).toEqual({ status: 'empty' })
  await server.close()
  put(`${agentDirOf(base)}/models.json`, { providers: {} })
  server = await boot(base, enabled)
  await remember(source, '书展签到地点：白鹭楼')
  const current = await inventory()
  expect(current.memory.sources[0].excerpt).toContain('白鹭楼')
  expect(JSON.stringify(current)).not.toContain('榆叶北廊')
}, 30_000)

test('the inventory includes all extractions beyond the prompt budget, removes a whole source and drops revoked private contributions', async () => {
  await setup()
  const api = browser()
  const a = await server.session('Atlas')
  const b = await server.session('Atlas')
  const c = await server.session('Atlas')
  const d = await server.session('Atlas')
  await remember(a, site, true)
  await remember(a, '书展备选地点：南门')
  await remember(b, time)
  await remember(c, '书展物料：名牌')
  await remember(d, '书展人数：三人')
  const all = await inventory()
  expect(all.memory.sources).toHaveLength(5)
  expect(all.memory.sources.filter(item => item.source === `/s/${a}`)).toHaveLength(2)
  const changed = await api.changeProjectMemory('Atlas', { revision: all.revision, confirmed: true, action: 'forget', source: `/s/${a}` })
  if (changed.status !== 'available') {throw new Error('Missing remaining records')}
  expect(changed.memory.sources.map(item => item.source)).toEqual([`/s/${d}`, `/s/${c}`, `/s/${b}`])
  await client().setShared(b, true)
  await client().setShared(b, false)
  expect((await server.call('PATCH', paths.projectMemory('Atlas'), clear(changed.revision))).status).toBe(409)
  await client().setArchived(c, true)
  await client().setArchived(c, false)
  expect((await inventory()).memory.sources.map(item => item.source)).toEqual([`/s/${d}`])
  await client().delete(d)
  await client().restore(d)
  expect(await api.projectMemory('Atlas')).toEqual({ status: 'empty' })
}, 30_000)

test('one live page can forget a real source, then clear only this project; new natural questions lose the facts, not preferences, handoff or transcripts', async () => {
  const base = await setup()
  const facts = () => Bun.file(`${base}/facts.json`).json()
  const a = await server.session('Atlas')
  const b = await server.session('Atlas')
  await remember(a, site, true)
  await remember(b, time)
  await client().rename(a, '场地踏勘 token=privateValue123 sk-syntheticExample')
  await client().rename(b, '早班排班确认')
  await confirmPreferences()
  const original = async (id: string) => (await server.snapshot(id)).view.messages
  const before = await Promise.all([original(a), original(b)])
  const first = await ask()
  expect(first.answer).toBe('早班简报｜签到地点：榆叶北廊，时间：08:35。现场请携带蓝色胸牌。')
  expect(await facts()).toEqual([true, true, true, true])
  expect(first.result).toMatchObject({ status: 'available', memory: {
    summary: expect.stringContaining('榆叶北廊'), canForget: true,
    matches: expect.arrayContaining([expect.objectContaining({ source: `/s/${a}`, title: expect.stringContaining('场地踏勘') }), expect.objectContaining({ source: `/s/${b}`, title: '早班排班确认' })]),
    pending: [expect.objectContaining({ source: `/s/${b}`, title: '早班排班确认' })],
  } })
  expect(JSON.stringify(first.result)).not.toContain('privateValue123')
  expect(JSON.stringify(first.result)).not.toContain('syntheticExample')
  if (!first.control.change) {throw new Error('Missing memory controls')}
  const forgetting = first.control.change({ action: 'forget', source: `/s/${a}` })
  expect(await first.control.change?.({ action: 'clear' })).toEqual(unavailable)
  const reduced = await forgetting
  const retained = expect.objectContaining({ source: `/s/${b}`, title: '早班排班确认', excerpt: expect.stringContaining(time) })
  expect(reduced).toMatchObject({ status: 'available', memory: { summary: '', matches: [retained], pending: [retained] } })
  expect(JSON.stringify(reduced)).not.toContain('榆叶北廊')
  expect(await first.control.open()).toEqual(reduced)
  const second = await ask()
  expect(second.answer).toBe('早班简报｜签到地点：待定，时间：08:35。现场请携带蓝色胸牌。')
  expect(await facts()).toEqual([false, true, true, true])
  expect(await second.control.change?.({ action: 'clear' })).toEqual({ status: 'empty' })
  expect(await second.control.open()).toEqual({ status: 'empty' })
  await first.revoked
  expect(await first.control.open()).toEqual(unavailable)
  const third = await ask()
  expect(third.answer).toBe('早班简报｜签到地点：待定，时间：待定。现场请携带蓝色胸牌。')
  expect(await facts()).toEqual([false, false, true, true])
  expect(third.result).toEqual({ status: 'empty' })
  expect(await Promise.all([original(a), original(b)])).toEqual(before)
  second.page.abort()
  third.page.abort()
  await server.close()
  server = await boot(base, enabled)
  await remember(a, '书展签到地点：白鹭楼')
  const fresh = await ask()
  expect(fresh.answer).toBe('早班简报｜签到地点：白鹭楼，时间：待定。现场请携带蓝色胸牌。')
  expect(await facts()).toEqual([false, false, true, true])
  fresh.page.abort()
}, 30_000)

test('the live page can only target disclosed excerpts; a destructive confirmation is stream-bound, single use and revoked on sharing', async () => {
  await setup()
  const a = await server.session('Atlas')
  await remember(a, site, true)
  const other = await server.session('Other')
  await remember(other, '书展签到地点：南苑', true)
  const hidden = await ask('把数字27写成中文。')
  expect(hidden.result).toMatchObject({ status: 'available', memory: { matches: [], pending: [] } })
  expect(await hidden.control.change?.({ action: 'forget', source: `/s/${a}` })).toEqual(unavailable)
  const id = await server.session('Atlas')
  const path = `/api/sessions/${id}`
  const page = crypto.randomUUID()
  const prove = async (body: unknown, origin = page) => {
    const response = await server.request('POST', `${path}/memory-check`, body, { [memoryPageHeader]: origin })
    expect(await response.text()).toBe('')
    return response.status
  }
  const stream = frames<FirstMemoryFrame>(await server.request('POST', `${path}/prompt`, { text: question, requestId: 'first' }, {
    accept: 'text/event-stream', [memoryPageHeader]: page, [memoryProjectHeader]: 'Atlas',
  }))
  try {
    expect((await stream.next()).value?.record).toEqual({ disposition: 'started' })
    expect((await stream.next()).value?.record).toMatchObject({ status: 'available' })
    const change = { action: 'forget', source: `/s/${a}` }
    expect(await prove({ check: 'early', change })).toBe(409)
    expect(await prove({ check: 'open' })).toBe(204)
    expect((await stream.next()).value?.record).toEqual({ check: 'open' })
    expect(await prove({ confirm: 'open' })).toBe(204)
    expect(await prove({ check: 'other', change: { action: 'forget', source: `/s/${other}` } })).toBe(409)
    expect(await prove({ check: 'change', change })).toBe(204)
    const proof = (await stream.next()).value?.record
    if (!proof || !('check' in proof) || !proof.commit) {throw new Error('Missing commit proof')}
    const commit = { confirm: 'change', commit: proof.commit }
    expect(await prove({ confirm: 'change' })).toBe(409)
    expect(await prove(commit, crypto.randomUUID())).toBe(409)
    expect(await prove(commit)).toBe(204)
    expect(await prove(commit)).toBe(409)
    const different = await ask(question, 'Other')
    expect(different.answer).toContain('南苑')
    await client().setShared(other, true)
    await client().setShared(other, false)
    expect(await different.control.change?.({ action: 'clear' })).toEqual(unavailable)
  } finally {
    await stream.return(undefined)
  }
}, 30_000)

test('concurrent extraction defeats stale clear, and a later source turn after restart cannot re-extract its old decision', async () => {
  const base = await setup()
  const a = await server.session('Atlas')
  await remember(a, site, true)
  await client().rename(a, 'Untitled')
  const first = await ask()
  expect(JSON.stringify(first.result)).not.toContain('Untitled')
  const b = await server.session('Atlas')
  await remember(b, time)
  expect(await first.control.change?.({ action: 'clear' })).toEqual(unavailable)
  const live = await ask()
  expect(live.answer).toContain('榆叶北廊，时间：08:35')
  expect(await live.control.change?.({ action: 'forget', source: `/s/${a}` })).toMatchObject({ status: 'available' })
  live.page.abort()
  await server.close()
  server = await boot(base, enabled)
  await remember(a, '书展签到地点：竹影厅')
  const next = await ask()
  expect(next.answer).toContain('竹影厅，时间：08:35')
  expect(JSON.stringify(next.result)).not.toContain('榆叶北廊')
  next.page.abort()
}, 30_000)

test('forget blocks the old source reply in recent context, without hiding a neighbor or a later reply from the very same transcript', async () => {
  const base = await setup()
  const recent = () => Bun.file(`${base}/recent.json`).json()
  const a = await server.session('Atlas')
  const b = await server.session('Atlas')
  await remember(a, site, true)
  await submit(a, '[[echo]] 旧摊号甲17')
  await submit(b, '[[echo]] 邻摊乙28')
  const original = (await server.snapshot(a)).view.messages
  const before = await ask()
  expect(JSON.stringify(before.result)).not.toContain('旧摊号甲17')
  expect(await recent()).toEqual({ present: [true, true, false], sources: [`/s/${a}`, `/s/${b}`, null] })
  expect(await before.control.change?.({ action: 'forget', source: `/s/${a}` })).toEqual({ status: 'empty' })
  const after = await ask()
  expect(await recent()).toEqual({ present: [false, true, false], sources: [null, `/s/${b}`, null] })
  expect((await server.snapshot(a)).view.messages).toEqual(original)
  before.page.abort()
  after.page.abort()
  await server.close()
  server = await boot(base, enabled)
  await submit(b, '稍后继续。')
  const continued = await submit(a, '[[echo]] 新摊号甲39')
  expect(assistantText(continued)).toContain('旧摊号甲17')
  expect(assistantText(continued)).toContain('新摊号甲39')
  const next = await ask()
  expect(await recent()).toEqual({ present: [false, true, true], sources: [null, `/s/${b}`, `/s/${a}`] })
  next.page.abort()
}, 30_000)

test('clear fences even chats awaiting their first extraction, but leaves other projects and future turns intact', async () => {
  const base = await setup()
  const english = 'What are the book fair check-in venue and time? Write our usual notice with what to bring. Mark unknowns TBD.'
  await remember(await server.session('Atlas'), 'Book fair check-in venue: Alder Arcade', true)
  await remember(await server.session('Other'), 'Book fair check-in time: 09:20', true)
  await server.close()
  server = await boot(base, { env: { BANGENT_PROVIDER: 'fake', BANGENT_MEMORY_IDLE_MS: '60000' } })
  const current = await ask(english)
  expect(current.answer).toBe('Check-in: Alder Arcade, TBD.')
  const pending = await server.session('Atlas')
  await client().rename(pending, 'Morning shift rota')
  await submit(pending, '[[decision: Decision: Book fair check-in time: 10:15]]')
  expect(await current.control.change?.({ action: 'clear' })).toEqual({ status: 'empty' })
  current.page.abort()
  await server.close()
  server = await boot(base, enabled)
  await remember(pending, 'Book fair check-in time: 11:45')
  const fresh = await ask(english)
  expect(fresh.answer).toBe('Check-in: TBD, 11:45.')
  expect(JSON.stringify(fresh.result)).not.toContain('10:15')
  expect(fresh.result).toMatchObject({ status: 'available', memory: { matches: [expect.objectContaining({ title: 'Morning shift rota', excerpt: 'Decision: Book fair check-in time: 11:45' })] } })
  const other = await ask(english, 'Other')
  expect(other.answer).toBe('Check-in: TBD, 09:20.')
  fresh.page.abort()
  other.page.abort()
}, 30_000)
