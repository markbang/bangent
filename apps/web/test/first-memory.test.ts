import { expect, test } from 'bun:test'
import { createClient, deliver, memoryPageHeader, memoryProjectHeader } from '@bangent/sdk'
import type { FirstMemoryResult, MemoryChange } from '@bangent/sdk'
import { createFirstMemory, promptAttempt, sourceLink } from '../src/chat/first-memory'
import { translate } from '../src/i18n/translate'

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

test('a pause preserves the original row but a late memory proof cannot disclose its contents', async () => {
  const { page, memory } = start()
  page.update({ open: async () => result })
  const row = memory.snapshot()
  memory.pause()
  expect(memory.snapshot()).toBe(row)
  expect(page.signal.aborted).toBe(false)
  const opening = memory.show()
  memory.pause()
  expect(page.signal.aborted).toBe(true)
  await opening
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

const venue = { source: '/s/visit', at: 1, title: 'Site visit [redacted]', excerpt: 'North hall' }
const rota = { source: '/s/shift', at: 2, title: '早班排班', excerpt: '08:35' }
const both: FirstMemoryResult = {
  status: 'available',
  memory: { canForget: true, summary: 'Meet in the north hall', pending: [rota], matches: [venue, { ...rota }] },
}
const retained: FirstMemoryResult = { status: 'available', memory: { canForget: true, summary: '', matches: [{ ...rota }], pending: [rota] } }

test('source links use only the private path and supplied label, with localized untitled fallback', () => {
  expect(sourceLink(venue, 'fallback')).toEqual({ href: '/s/visit', title: 'Site visit [redacted]' })
  expect(sourceLink(rota, 'fallback')).toEqual({ href: '/s/shift', title: '早班排班' })
  for (const title of [undefined, '   ', 'Untitled']) {
    expect(sourceLink({ ...venue, title }, translate('zh', 'memory.untitled'))).toEqual({ href: '/s/visit', title: '未命名对话' })
    expect(sourceLink({ ...venue, title }, translate('en', 'memory.untitled'))).toEqual({ href: '/s/visit', title: 'Untitled chat' })
  }
  for (const source of ['//example.test/s/visit', '/s/visit?other', '/settings', '/s/visit/other']) {
    expect(sourceLink({ ...venue, source }, 'fallback')).toBeUndefined()
  }
})

test('no change before proof or without both capabilities; an undisclosed or substituted source cannot be selected', async () => {
  const { memory, page } = start()
  const proof = Promise.withResolvers<FirstMemoryResult>()
  let writes = 0
  page.update({ open: () => proof.promise, change: async () => {writes++; return { status: 'empty' }} })
  const opening = memory.show()
  memory.review('clear')
  expect(memory.snapshot()?.review).toBeUndefined()
  proof.resolve(result)
  await opening
  memory.review('clear')
  expect(memory.snapshot()?.sources).toBeUndefined()
  await memory.confirm(memory.snapshot()!)
  expect(writes).toBe(0)

  const legacy = start()
  legacy.page.update({ open: async () => both })
  await legacy.memory.show()
  legacy.memory.review(venue)
  expect(legacy.memory.snapshot()?.review).toBeUndefined()
  expect(legacy.memory.snapshot()?.dialog).toEqual(both)

  const live = start()
  live.page.update({ open: async () => retained, change: async () => ({ status: 'empty' }) })
  await live.memory.show()
  live.memory.review(venue)
  live.memory.review({ ...rota, title: 'Replacement' })
  expect(live.memory.snapshot()?.review).toBeUndefined()
})

test('a second excerpt reviews its own text but can commit only once for the whole source', async () => {
  const { memory, page } = start()
  const second = { ...rota, excerpt: 'Meet at 08:35 by the gate' }
  const changes: Array<MemoryChange> = []
  const response = Promise.withResolvers<FirstMemoryResult>()
  page.update({
    open: async () => ({ status: 'available', memory: { canForget: true, summary: '', pending: [rota], matches: [venue, second] } }),
    change: change => {changes.push(change); return response.promise},
  })
  await memory.show()
  memory.review(rota)
  const first = memory.snapshot()!
  memory.cancel()
  expect(memory.snapshot()?.restore).toBe(rota)
  memory.review({ ...second })
  expect(memory.snapshot()?.review).toBeUndefined()
  memory.review(second)
  expect(memory.snapshot()?.review).toBe(second)
  memory.cancel()
  expect(memory.snapshot()?.restore).toBe(second)
  memory.review(second)
  const reviewed = memory.snapshot()!
  memory.review(venue)
  await memory.confirm(first)
  expect(changes).toEqual([])
  const saving = memory.confirm(reviewed)
  memory.cancel()
  memory.review(rota)
  await memory.confirm(memory.snapshot()!)
  response.resolve({ status: 'available', memory: { canForget: true, summary: '', pending: [], matches: [venue] } })
  await saving
  for (const stale of [rota, second]) {
    memory.review(stale)
    expect(memory.snapshot()?.review).toBeUndefined()
  }
  await memory.confirm(reviewed)
  expect(changes).toEqual([{ action: 'forget', source: rota.source }])
  expect(memory.snapshot()?.notice).toBe('forgotten')
  expect([...memory.snapshot()!.sources!.keys()]).toEqual([venue.source])
})

test('cancel restores the exact action; one confirmed change replaces the open view and leaves the other source actionable', async () => {
  const { memory, page } = start()
  const changes: Array<MemoryChange> = []
  const response = Promise.withResolvers<FirstMemoryResult>()
  let opens = 0
  page.update({
    open: async () => {opens++; return both},
    change: async change => {
      changes.push(change)
      return change.action === 'clear' ? { status: 'empty' } : response.promise
    },
  })
  await memory.show()
  expect([...memory.snapshot()!.sources!]).toEqual([[rota.source, [rota, { ...rota }]], [venue.source, [venue]]])
  memory.review('clear')
  const cancelled = memory.snapshot()!
  memory.cancel()
  expect(memory.snapshot()?.restore).toBe('clear')
  memory.review(rota)
  memory.cancel()
  expect(memory.snapshot()?.restore).toBe(rota)
  memory.review(venue)
  const reviewed = memory.snapshot()!
  await memory.confirm(cancelled)
  expect(changes).toEqual([])
  const writing = memory.confirm(reviewed)
  await memory.confirm(reviewed)
  await memory.confirm(memory.snapshot()!)
  memory.cancel()
  memory.review('clear')
  await memory.show()
  expect(memory.snapshot()?.saving).toBe(true)
  expect(changes).toEqual([{ action: 'forget', source: '/s/visit' }])
  response.resolve(retained)
  await writing
  expect(memory.snapshot()?.dialog).toEqual(retained)
  expect(memory.snapshot()?.notice).toBe('forgotten')
  expect([...memory.snapshot()!.sources!.keys()]).toEqual(['/s/shift'])
  expect(JSON.stringify(memory.snapshot())).not.toContain('hall')
  memory.review(rota)
  expect(memory.snapshot()?.review).toBe(rota)
  memory.cancel()
  memory.review('clear')
  await memory.confirm(memory.snapshot()!)
  expect(changes).toEqual([{ action: 'forget', source: '/s/visit' }, { action: 'clear' }])
  expect(memory.snapshot()?.dialog).toEqual({ status: 'empty' })
  expect(memory.snapshot()?.notice).toBe('cleared')
  expect(memory.snapshot()?.sources).toBeUndefined()
  expect(opens).toBe(1)
})

test('when the last disclosed source is gone, undisclosed memory can still be cleared after another access check', async () => {
  const { memory, page } = start()
  let visible: FirstMemoryResult = retained
  page.update({ open: async () => visible, change: async change => {
    visible = change.action === 'clear' ? { status: 'empty' } : { status: 'empty', canClear: true }
    return visible
  } })
  await memory.show()
  memory.review(rota)
  await memory.confirm(memory.snapshot()!)
  expect(memory.snapshot()?.dialog).toEqual({ status: 'empty', canClear: true })
  expect(memory.snapshot()?.sources?.size).toBe(0)
  memory.hide()
  expect(memory.snapshot()).toEqual({ id: 'new', project: 'Atlas' })
  await memory.show()
  memory.review(rota)
  expect(memory.snapshot()?.review).toBeUndefined()
  memory.review('clear')
  await memory.confirm(memory.snapshot()!)
  expect(memory.snapshot()?.dialog).toEqual({ status: 'empty' })
  memory.review('clear')
  expect(memory.snapshot()?.review).toBeUndefined()
})

test('revocation, refusal and a lost response retire the review and old values without guessing or resending', async () => {
  for (const failure of ['revoked', 'refused', 'lost', 'old summary', 'old source']) {
    const { memory, page } = start()
    let opens = 0
    let writes = 0
    const response = Promise.withResolvers<FirstMemoryResult>()
    page.update({ open: async () => {opens++; return both}, change: () => {writes++; return response.promise} })
    await memory.show()
    memory.review(venue)
    const reviewed = memory.snapshot()!
    const writing = memory.confirm(reviewed)
    if (failure === 'lost') {response.reject(new Error('no receipt'))}
    else if (failure === 'refused') {response.resolve({ status: 'unavailable' })}
    else if (failure === 'old summary') {response.resolve(result)}
    else if (failure === 'old source') {response.resolve({ status: 'available', memory: { summary: '', pending: [venue], matches: [] } })}
    else {
      response.resolve(retained)
      page.update(undefined)
      expect(memory.snapshot()?.dialog).toEqual({ status: 'unavailable' })
    }
    await writing
    expect(memory.snapshot()).toEqual({ id: 'new', project: 'Atlas', dialog: { status: 'unavailable' }, notice: 'unknown' })
    expect(page.signal.aborted).toBe(true)
    await memory.confirm(reviewed)
    memory.hide()
    await memory.show()
    expect(memory.snapshot()?.dialog).toEqual({ status: 'unavailable' })
    expect([opens, writes]).toEqual([1, 1])
  }
})

test('a revoked source, disconnect, new login, unmount or another visit beats a late change', async () => {
  for (const reason of ['source', 'offline', 'login', 'unmount', 'navigation']) {
    let signedIn = true
    const memory = createFirstMemory()
    const page = memory.begin(session.project, () => signedIn)(session)!
    memory.navigate('/s/new')
    const response = Promise.withResolvers<FirstMemoryResult>()
    page.update({ open: async () => both, change: () => response.promise })
    await memory.show()
    memory.review(venue)
    const writing = memory.confirm(memory.snapshot()!)
    const notices: Array<string> = []
    memory.subscribe(lost => {if (lost) {notices.push(lost)}})
    if (reason === 'source') {memory.changed('visit', { ...session, id: 'visit', shared: true })}
    if (reason === 'offline') {memory.interrupted()}
    if (reason === 'login') {signedIn = false}
    if (reason === 'unmount') {memory.hide()}
    if (reason === 'navigation') {memory.navigate('/s/other')}
    response.resolve(retained)
    await writing
    expect(page.signal.aborted).toBe(true)
    expect(memory.snapshot()).toBeUndefined()
    expect(notices).toEqual(reason === 'source' || reason === 'offline' ? ['unknown'] : [])
  }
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
