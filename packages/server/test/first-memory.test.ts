import { afterEach, expect, test } from 'bun:test'
import { createClient } from '@bangent/sdk'
import type { MemoryView } from '@bangent/sdk'
import { boot, cleanup, follow, frames, settled, tempBase } from './helpers'
import type { Booted } from './helpers'

let server: Booted
afterEach(async () => {
  await server?.close()
  cleanup()
})

async function seed() {
  const base = tempBase()
  server = await boot(base, { env: { BANGENT_PROVIDER: 'fake', BANGENT_MEMORY_IDLE_MS: '30' } })
  server.pi.projects.create('Atlas')
  const source = await server.session('Atlas')
  const from = await server.snapshot(source)
  await server.prompt(source, '[[decision: Decision: 周五书展志愿者签到通知的集合地点为榆叶北廊；胸牌已印好。]]')
  await follow(server, source, settled, { from })
  const summaries = new Bun.Glob('data/project-memory/**/memory_summary.md')
  for (let i = 0; i < 100; i++) {
    for (const file of summaries.scanSync({ cwd: base, absolute: true })) {
      if ((await Bun.file(file).text()).includes('榆叶北廊')) {return source}
    }
    await Bun.sleep(50)
  }
  throw new Error('No consolidated decision')
}

const question = '给周五书展志愿者写一条可直接发群的签到通知，写清集合地点和到场时间。'
const post = (id: string, text = question, requestId = 'first') => server.request('POST', `/api/sessions/${id}/prompt`, { text, requestId, memoryProject: 'Atlas' }, { accept: 'text/event-stream' })

test('only the initiating first prompt receives its automatic memory after acceptance', async () => {
  const source = await seed()
  const id = await server.session('Atlas')
  const response = await post(id)
  expect(response.headers.get('content-type')).toContain('text/event-stream')
  expect(response.headers.get('cache-control')).toContain('no-store')
  const stream = frames<unknown>(response)
  try {
    expect((await stream.next()).value?.record).toEqual({ disposition: 'started' })
    const result = (await stream.next()).value?.record
    expect(JSON.stringify(result)).toContain('胸牌已印好')
    expect(result).toMatchObject({ status: 'available', memory: { summary: expect.stringContaining('榆叶北廊'), matches: [expect.objectContaining({ source: `/s/${source}` })] } })
    const retry = frames<unknown>(await post(id))
    expect((await retry.next()).value?.record).toEqual({ disposition: 'started' })
    expect((await retry.next()).value?.record).toEqual({ status: 'unavailable' })
    expect((await retry.next()).done).toBe(true)
    await server.call('PATCH', `/api/sessions/${source}`, { archived: true })
    await server.call('PATCH', `/api/sessions/${source}`, { archived: false })
    expect((await stream.next()).done).toBe(true)
  } finally {
    await stream.return(undefined)
  }
})

function browser() {
  return createClient({ baseUrl: 'http://localhost', fetch: (url, init) => server.app.fetch(new Request(url, init)) }).sessions
}

async function start(id: string, text = question, project = 'Atlas') {
  const page = new AbortController()
  const ready = Promise.withResolvers<MemoryView | undefined>()
  const removed = Promise.withResolvers<void>()
  const answer = await browser().firstPrompt(id, { requestId: 'first', text }, {
    project, signal: page.signal, update(view) {
      ready.resolve(view)
      if (!view) {removed.resolve()}
    },
  })
  expect(answer).toEqual({ disposition: 'started' })
  return { page, ready: ready.promise, removed: removed.promise }
}

test('a summary without links still expires when its source disappears, even after restoration', async () => {
  const source = await seed()
  const id = await server.session('Atlas')
  const { ready, removed } = await start(id, '把数字 27 写成中文。')
  const view = await ready
  expect(await view?.open()).toMatchObject({ status: 'available', memory: { summary: expect.stringContaining('榆叶北廊'), matches: [], pending: [] } })
  await browser().delete(source)
  await browser().restore(source)
  await removed
  expect(await view?.open()).toEqual({ status: 'unavailable' })
})

test('an unopened view cannot survive sharing and unsharing the current session', async () => {
  await seed()
  const id = await server.session('Atlas')
  const { ready, removed } = await start(id)
  const view = await ready
  await browser().setShared(id, true)
  await browser().setShared(id, false)
  expect(await view?.open()).toEqual({ status: 'unavailable' })
  await removed
})

test('logout removes an already open view without another page request', async () => {
  await seed()
  const id = await server.session('Atlas')
  const { ready, removed } = await start(id)
  const view = await ready
  expect((await view?.open())?.status).toBe('available')
  expect((await server.call('POST', '/api/auth/logout')).status).toBe(200)
  await removed
  expect(await view?.open()).toEqual({ status: 'unavailable' })
})

test('an empty recall is different from an unverifiable or non-private one', async () => {
  await seed()
  server.pi.projects.create('Other')
  const empty = await start(await server.session('Other'), question, 'Other')
  expect(await (await empty.ready)?.open()).toEqual({ status: 'empty' })
  empty.page.abort()
  const shared = await server.session('Atlas')
  await browser().setShared(shared, true)
  expect(await (await start(shared)).ready).toBeUndefined()
  expect(await (await start(await server.session('Atlas'), question, 'Other')).ready).toBeUndefined()
  const base = server.base
  await server.close()
  server = await boot(base, { env: { BANGENT_MEMORY_IDLE_MS: '0' } })
  expect(await (await start(await server.session('Atlas'))).ready).toBeUndefined()
})

test('abandoning a first response leaves Pi running and cannot be undone by repeating the request', async () => {
  await seed()
  const id = await server.session('Atlas')
  const from = await server.snapshot(id)
  const live = await start(id, '[[read: missing.txt]]')
  live.page.abort()
  await live.removed
  const { records } = await follow(server, id, settled, { from })
  expect(records.at(-1)).toMatchObject({ type: 'agent_settled', aborted: false })
  expect(records.filter(r => r.type === 'turn_start')).toHaveLength(2)
  expect(JSON.stringify(records)).not.toContain('榆叶北廊')
  expect(JSON.stringify(await server.snapshot(id))).not.toContain('榆叶北廊')
  expect(await (await start(id, '[[read: missing.txt]]')).ready).toBeUndefined()
  expect(await browser().prompt(id, { text: '[[read: missing.txt]]', requestId: 'first' })).toEqual({ disposition: 'started' })
})

test('identical queued prompts and a later run cannot claim or replace the first view', async () => {
  await seed()
  const id = await server.session('Atlas')
  const from = await server.snapshot(id)
  const text = '[[project_default: {"action":"add","text":"书展通知","language":"zh"}]]'
  const live = await start(id, text)
  const view = await live.ready
  const original = await view?.open()
  expect(original?.status).toBe('available')
  const dialog = (await follow(server, id, v => v.dialogs.length > 0, { from })).view.dialogs[0]
  for (const behavior of ['steer', 'followUp'] as const) {
    const unavailable = Promise.withResolvers<MemoryView | undefined>()
    const answer = await browser().firstPrompt(id, { requestId: behavior, text, behavior }, {
      project: 'Atlas', signal: live.page.signal, update: unavailable.resolve,
    })
    expect(answer).toEqual({ disposition: 'queued' })
    expect(await unavailable.promise).toBeUndefined()
  }
  expect(await view?.open()).toEqual(original)
  expect(dialog.method).toBe('confirm')
  await browser().abort(id)
  await follow(server, id, settled, { from })
  const next = frames<unknown>(await post(id, question, 'next'))
  expect((await next.next()).value?.record).toEqual({ disposition: 'started' })
  expect((await next.next()).value?.record).toEqual({ status: 'unavailable' })
  expect(await view?.open()).toEqual(original)
  live.page.abort()
})

test('a late open confirmation cannot bring back a page which has left', async () => {
  await seed()
  const id = await server.session('Atlas')
  const live = await start(id)
  const view = await live.ready
  const opening = view?.open()
  live.page.abort()
  expect(await opening).toEqual({ status: 'unavailable' })
  expect(await view?.open()).toEqual({ status: 'unavailable' })
})
