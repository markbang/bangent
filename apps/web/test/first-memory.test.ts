import { expect, test } from 'bun:test'
import { createClient, deliver, memoryPageHeader, memoryProjectHeader } from '@bangent/sdk'
import type { FirstMemoryResult } from '@bangent/sdk'
import { createFirstMemory, promptAttempt } from '../src/chat/first-memory'

const session = { id: 'new', project: 'Atlas', title: '' }
const result: FirstMemoryResult = { status: 'available', memory: { summary: 'history', pending: [], matches: [] } }

function start() {
  const memory = createFirstMemory()
  const page = memory.begin(session.project, () => true)(session)
  if (!page) {throw new Error('Expected a private session')}
  memory.navigate('/s/new')
  return { memory, page }
}

test('only the creating page can follow its one navigation, even with a slow creation or an early result', async () => {
  const memory = createFirstMemory()
  const stale = memory.begin(session.project, () => true)
  memory.navigate('/settings')
  expect(stale(session)).toBeUndefined()
  expect(memory.begin('elsewhere', () => true)(session)).toBeUndefined()
  expect(memory.begin(session.project, () => true)({ ...session, shared: true })).toBeUndefined()
  let signedIn = true
  const page = memory.begin(session.project, () => signedIn)(session)!
  page.update({ open: async () => result })
  await memory.show()
  expect(memory.snapshot()?.dialog).toBeUndefined()
  memory.navigate('/s/new')
  await memory.show()
  expect(memory.snapshot()?.dialog).toEqual(result)
  expect(createFirstMemory().snapshot()).toBeUndefined()
  signedIn = false
  memory.checkLogin()
  expect(page.signal.aborted).toBe(true)
  expect(memory.snapshot()).toBeUndefined()
})

test('each opening checks again, dismissing erases the body, a delayed answer cannot replace a newer opening', async () => {
  const { page, memory } = start()
  let calls = 0
  let finish!: (answer: FirstMemoryResult) => void
  const pending = new Promise<FirstMemoryResult>(resolve => {finish = resolve})
  page.update({ open: async () => ++calls === 2 ? pending : calls === 3 ? { status: 'empty' } : result })
  await memory.show()
  expect(memory.snapshot()?.dialog).toEqual(result)
  memory.hide()
  expect(memory.snapshot()?.dialog).toBeUndefined()
  const delayed = memory.show()
  memory.hide()
  await memory.show()
  finish(result)
  await delayed
  expect(calls).toBe(3)
  expect(memory.snapshot()?.dialog).toEqual({ status: 'empty' })
})

test('a clear between resolve and render cannot display a body, nor can a late view revive it', async () => {
  const { page, memory } = start()
  const seen: Array<string> = []
  memory.subscribe(() => seen.push(memory.snapshot()?.dialog?.status ?? 'closed'))
  const view = { open: () => Promise.resolve(result) }
  page.update(view)
  const opening = memory.show()
  page.update(undefined)
  await opening
  page.update(view)
  await memory.show()
  expect(memory.snapshot()?.dialog).toEqual({ status: 'unavailable' })
  expect(seen).not.toContain('available')
})

test('a clear erases an open result synchronously, also when opened before delivery', async () => {
  const { page, memory } = start()
  await memory.show()
  expect(memory.snapshot()?.dialog?.status).toBe('checking')
  const shown = new Promise<void>(resolve => {
    memory.subscribe(() => {if (memory.snapshot()?.dialog?.status === 'available') {resolve()}})
  })
  page.update({ open: () => Promise.resolve(result) })
  await shown
  expect(memory.snapshot()?.dialog).toEqual(result)
  page.update(undefined)
  expect(memory.snapshot()?.dialog).toEqual({ status: 'unavailable' })
})

test('navigation, visibility loss and local revocation abort before a pending check can resolve', async () => {
  for (const revoke of [
    (m: ReturnType<typeof createFirstMemory>) => m.navigate('/s/other'),
    (m: ReturnType<typeof createFirstMemory>) => m.changed('new', { ...session, project: 'moved' }),
    (m: ReturnType<typeof createFirstMemory>) => m.changed('new', { ...session, shared: true }),
    (m: ReturnType<typeof createFirstMemory>) => m.changed('old', { ...session, id: 'old', archived: true }),
    (m: ReturnType<typeof createFirstMemory>) => m.changed('old', null),
    (m: ReturnType<typeof createFirstMemory>) => m.leave(),
  ]) {
    const { page, memory } = start()
    page.update({ open: async () => result })
    const opening = memory.show()
    revoke(memory)
    expect(page.signal.aborted).toBe(true)
    memory.navigate('/s/new')
    await opening
    expect(memory.snapshot()).toBeUndefined()
  }
})

test('an archived source in a received list clears the entire view, including the summary', async () => {
  const { page, memory } = start()
  page.update({ open: async () => ({ status: 'available', memory: { summary: 'history', pending: [], matches: [{ source: '/s/old', at: 1, excerpt: 'detail' }] } }) })
  await memory.show()
  memory.listed([{ ...session, id: 'unrelated', archived: true }])
  expect(memory.snapshot()?.dialog?.status).toBe('available')
  memory.listed([{ ...session, id: 'old', archived: true }])
  expect(memory.snapshot()).toBeUndefined()
  expect(page.signal.aborted).toBe(true)
})

test('an observed receipt still settles an unknown acceptance without a second POST', async () => {
  const { page } = start()
  let sent = 0
  const { sessions } = createClient({ fetch: async () => {sent++; throw new Error('lost response')} })
  const attempt = promptAttempt(sessions, session.id, { requestId: 'same', text: 'hello' }, page)
  expect((await deliver(attempt, { received: () => sent > 0 })).status).toBe('delivered')
  expect(sent).toBe(1)
})

test('a JSON-only server confirms the first prompt without a view or a resend', async () => {
  const { memory, page } = start()
  const body = { requestId: 'same', text: 'hello' }
  const requests: Array<string> = []
  const { sessions } = createClient({ fetch: async (_, init) => {
    requests.push(String(init.body))
    return Response.json({ disposition: 'started' })
  } })
  expect(await promptAttempt(sessions, session.id, body, page)()).toEqual({ disposition: 'started' })
  expect(requests).toEqual([JSON.stringify(body)])
  await memory.show()
  expect(memory.snapshot()?.dialog?.status).toBe('unavailable')
})

for (const lost of ['first frame', 'response', 'silence']) {
  test(`${lost}: only the original attempt opts in; retry uses the same ID and raw JSON without memory`, async () => {
    const { memory, page } = start()
    const requests: Array<{ body: string; stream: boolean; page: boolean; project: boolean }> = []
    const client = createClient({ fetch: async (_, init) => {
      const headers = new Headers(init.headers)
      requests.push({
        body: String(init.body), stream: headers.get('accept') === 'text/event-stream',
        page: headers.has(memoryPageHeader), project: headers.has(memoryProjectHeader),
      })
      if (requests.length !== 1) {return Response.json({ disposition: 'started' })}
      if (lost === 'response') {throw new Error('lost response')}
      return new Response(lost === 'silence' ? new ReadableStream() : '', { headers: { 'content-type': 'text/event-stream' } })
    } })
    const body = { requestId: 'same', text: 'hello' }
    const attempt = promptAttempt(client.sessions, session.id, body, page)
    const answer = await deliver(attempt)
    expect(answer.status).toBe('delivered')
    expect(requests).toEqual([
      { body: JSON.stringify(body), stream: true, page: true, project: true },
      { body: JSON.stringify(body), stream: false, page: false, project: false },
    ])
    await memory.show()
    expect(memory.snapshot()?.dialog?.status).toBe('unavailable')
  }, 10_000)
}
