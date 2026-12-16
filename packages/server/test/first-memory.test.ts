import { afterEach, expect, test } from 'bun:test'
import { createClient, memoryPageHeader, memoryProjectHeader } from '@bangent/sdk'
import type { MemoryView } from '@bangent/sdk'
import { agentDirOf, boot, cleanup, follow, frames, put, settled, tempBase } from './helpers'
import type { Booted } from './helpers'

let server: Booted
afterEach(async () => {
  await server?.close()
  cleanup()
})

async function seed(extension?: string) {
  const base = tempBase()
  if (extension) {put(`${agentDirOf(base)}/extensions/slow.ts`, extension)}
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
const post = (id: string, text = question, requestId = 'first') => server.request('POST', `/api/sessions/${id}/prompt`, { text, requestId }, {
  accept: 'text/event-stream', [memoryPageHeader]: crypto.randomUUID(), [memoryProjectHeader]: 'Atlas',
})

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

test('missing page or project proof and malformed project metadata still submit an ordinary prompt', async () => {
  await seed()
  const variants: Array<Record<string, string>> = [
    { [memoryProjectHeader]: 'Atlas' },
    { [memoryPageHeader]: crypto.randomUUID() },
    { [memoryPageHeader]: crypto.randomUUID(), [memoryProjectHeader]: '%' },
  ]
  for (const headers of variants) {
    const id = await server.session('Atlas')
    const response = await server.request('POST', `/api/sessions/${id}/prompt`, { text: question, requestId: 'first' }, { accept: 'text/event-stream', ...headers })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('application/json')
    expect(await response.json()).toEqual({ disposition: 'started' })
    expect(await (await start(id)).ready).toBeUndefined()
  }
})

test('a non-ASCII project with delimiters matches only its exact name', async () => {
  await seed()
  const project = '书展 %2B + #, 🦉'
  server.pi.projects.create(project)
  const live = await start(await server.session(project), question, project)
  try {
    expect(await (await live.ready)?.open()).toEqual({ status: 'empty' })
    expect(await (await start(await server.session(project), question, decodeURIComponent(project))).ready).toBeUndefined()
  } finally {
    live.page.abort()
  }
})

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

function holdFrame(field: 'disposition' | 'check') {
  const held = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const end = Promise.withResolvers<void>()
  const sessions = createClient({ baseUrl: 'http://localhost', fetch: async (url, init) => {
    const response = await server.app.fetch(new Request(url, init))
    if (!response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) {return response}
    const stream = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      async transform(bytes, controller) {
        if (new TextDecoder().decode(bytes).startsWith(`data: {"${field}":`)) {
          held.resolve()
          await release.promise
        }
        controller.enqueue(bytes)
      },
      flush: () => end.promise,
    }))
    return new Response(stream, { headers: response.headers })
  } }).sessions
  return { sessions, held: held.promise, release: release.resolve, end: end.resolve }
}

test('a delayed stream check cannot authorize opening after the summary source was deleted and restored, even before EOF', async () => {
  const source = await seed()
  const id = await server.session('Atlas')
  const page = new AbortController()
  const stream = holdFrame('check')
  const ready = Promise.withResolvers<MemoryView | undefined>()
  try {
    await stream.sessions.firstPrompt(id, { text: '把数字 27 写成中文。', requestId: 'first' }, {
      project: 'Atlas', signal: page.signal, update: ready.resolve,
    })
    const view = await ready.promise
    const opening = view?.open()
    await stream.held
    await browser().delete(source)
    await browser().restore(source)
    stream.release()
    expect((await opening)?.status).toBe('unavailable')
    expect(await view?.open()).toEqual({ status: 'unavailable' })
  } finally {
    page.abort()
    stream.release()
    stream.end()
  }
})

test('an already observed stream close defeats an in-flight final response; another page cannot confirm', async () => {
  await seed()
  const id = await server.session('Atlas')
  const page = new AbortController()
  const ready = Promise.withResolvers<MemoryView | undefined>()
  const held = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const removed = Promise.withResolvers<void>()
  const sessions = createClient({ baseUrl: 'http://localhost', fetch: async (url, init) => {
    if (url.endsWith('/memory-check') && String(init.body).includes('"confirm"')) {
      const other = new Headers(init.headers)
      other.set('x-bangent-memory-page', crypto.randomUUID())
      const denied = await server.app.fetch(new Request(url, { ...init, headers: other }))
      expect(denied.status).toBe(409)
      expect(await denied.text()).toBe('')
      const response = await server.app.fetch(new Request(url, init))
      expect(response.status).toBe(204)
      const replay = await server.app.fetch(new Request(url, init))
      expect(replay.status).toBe(409)
      held.resolve()
      await release.promise
      return response
    }
    return server.app.fetch(new Request(url, init))
  } }).sessions
  try {
    await sessions.firstPrompt(id, { text: question, requestId: 'first' }, {
      project: 'Atlas', signal: page.signal, update(view) {
        ready.resolve(view)
        if (!view) {removed.resolve()}
      },
    })
    const view = await ready.promise
    const opening = view?.open()
    await held.promise
    await browser().setShared(id, true)
    await removed.promise
    release.resolve()
    expect(await opening).toEqual({ status: 'unavailable' })
    expect(await view?.open()).toEqual({ status: 'unavailable' })
  } finally {
    page.abort()
    release.resolve()
  }
})

test('leaving with an accepted but silent first frame recovers the disposition without a second run', async () => {
  await seed()
  const id = await server.session('Atlas')
  const from = await server.snapshot(id)
  const page = new AbortController()
  const stream = holdFrame('disposition')
  const updates: Array<MemoryView | undefined> = []
  const body = { text: question, requestId: 'first' }
  try {
    const submitted = stream.sessions.firstPrompt(id, body, { project: 'Atlas', signal: page.signal, update: view => updates.push(view) })
    await stream.held
    page.abort()
    expect(await submitted).toEqual({ disposition: 'started' })
    expect(await browser().prompt(id, body)).toEqual({ disposition: 'started' })
    stream.release()
    const { records } = await follow(server, id, settled, { from })
    expect(records.filter(record => record.type === 'turn_start')).toHaveLength(1)
    expect(records.at(-1)).toMatchObject({ aborted: false })
    expect(updates).toEqual([undefined])
  } finally {
    stream.release()
    stream.end()
  }
})

test('a healthy stream keeps a slow first context verifiable after acceptance', async () => {
  await seed(`export default function (pi) {
    let slow = false
    pi.on('before_agent_start', event => {slow = event.prompt === 'slow assembly'})
    pi.on('agent_start', async () => {
      if (slow) await new Promise(resolve => setTimeout(resolve, 6400))
    })
  }`)
  const id = await server.session('Atlas')
  const live = await start(id, 'slow assembly')
  const accepted = performance.now()
  try {
    const view = await live.ready
    expect((await view?.open())?.status).toBe('available')
    expect(performance.now() - accepted).toBeGreaterThan(6000)
  } finally {
    live.page.abort()
  }
}, 15_000)
