import { describe, expect, test } from 'bun:test'
import { ApiError, createClient, createSessionView, formatCursor } from '@bangent/sdk'
import type { SessionSearchHit, SessionSnapshot, StreamedRecord } from '@bangent/sdk'
import { locateHistoryHit, scanHistory } from '../src/chat/history-search'
import { readReadingPage } from '../src/chat/reading-position'
import { createSessionSync } from '../src/chat/use-session'
import type { SessionLoad, SessionSyncClient } from '../src/chat/use-session'

type Message = SessionSnapshot['view']['messages'][number]

const epoch = 'e1'
const revision = 'r1'
const message = (index: number): Message => ({ role: 'user', content: `m${index}`, timestamp: index })
const range = (from: number, to: number) => Array.from({ length: to - from }, (_, at) => message(from + at))
const texts = (messages: ReadonlyArray<Message>) => messages.map((entry) => entry.role === 'user' ? entry.content : entry.role)

/** A session whose snapshot holds Pi messages 10 and 11; the stream stays open until the test ends. */
async function open(client: Partial<SessionSyncClient>, first?: Promise<SessionSnapshot | undefined>) {
  const abort = new AbortController()
  const snapshot: SessionSnapshot = {
    session: { id: 's1', project: '.', cwd: '/workspace', title: 'Paging' },
    cursor: formatCursor({ epoch, seq: 12 }),
    traceEpoch: revision,
    view: createSessionView({ messages: range(10, 12) }),
    draft: '',
    history: { before: formatCursor({ epoch, seq: 10 }) },
  }
  let gets = 0
  const ready = Promise.withResolvers<void>()
  const warnings: Array<string> = []
  const controller = createSessionSync({
    sessionId: 's1',
    signal: abort.signal,
    client: {
      async get() {
        gets++
        return snapshot
      },
      async *events(_id, _cursor, options): AsyncGenerator<StreamedRecord> {
        await new Promise((resolve) => {options?.signal?.addEventListener('abort', resolve)})
        for (const item of [] as Array<StreamedRecord>) {yield item}
      },
      history: async () => ({ messages: [], before: null }),
      historyAfter: async () => ({ messages: [], after: null }),
      ...client,
    },
    onLoad: (load: SessionLoad) => {if (load.status === 'ready') {ready.resolve()}},
    onMoved: () => {},
    onWarn: (text) => {warnings.push(text)},
    first,
    wait: async () => !abort.signal.aborted,
  })
  void controller.start()
  await ready.promise
  return { controller, snapshot, gets: () => gets, warnings, close: () => abort.abort() }
}

test('restoring, paging both ways and locating a hit opt in per page, not on the search POST', async () => {
  const requests: Array<string> = []
  const client = createClient({ fetch: async (url, init) => {
    requests.push(`${init.method ?? 'GET'} ${url}`)
    if (init.method === 'POST') {
      expect(init.body).toBe(JSON.stringify({ query: 'm3', view: 'compact' }))
      const hit = { messageIndex: 3, contentIndex: 0, matchIndex: 0, field: 'text', offset: 0, length: 2, before: 'e1:4' }
      return Response.json({ hits: [hit], next: null, traceEpoch: revision })
    }
    const query = new URL(url, 'https://example.test').searchParams
    if (query.get('after') === 'e1:4') {return Response.json({ messages: range(4, 6), after: 'e1:6' })}
    if (query.get('after') === 'e1:2') {return Response.json({ messages: range(2, 4), after: 'e1:4' })}
    if (query.get('before') === 'e1:2') {return Response.json({ messages: range(0, 2), before: null })}
    return Response.json({ messages: range(2, 4), before: 'e1:2' })
  } }).sessions
  const session = await open({ historyAfter: client.historyAfter, history: client.history })
  try {
    const signal = new AbortController().signal
    const restored = await readReadingPage(client, 's1', revision, 'e1:10', 3, signal)
    if (!restored) {throw new Error('Missing reading page')}
    expect((await session.controller.loadLater(revision, restored))?.kind).toBe('restored')
    expect((await session.controller.loadEarlier(revision, restored))?.kind).toBe('restored')
    const scope = { sessionId: 's1', traceEpoch: revision, query: 'm3' }
    const hits: Array<SessionSearchHit> = []
    await scanHistory(client, scope, signal, batch => hits.push(...batch))
    expect((await locateHistoryHit(client, scope, hits[0], signal)).base).toBe(3)
    const page = '/api/sessions/s1/history?'
    const view = '&compact=1&openui=2&traceEpoch=r1'
    expect(requests).toEqual([
      `GET ${page}after=e1%3A2${view}`, `GET ${page}after=e1%3A4${view}`, `GET ${page}before=e1%3A2${view}`,
      'POST /api/sessions/s1/search', `GET ${page}before=e1%3A4${view}`,
    ])
  } finally {session.close()}
})

describe('a restored window pages both ways', () => {
  test('forward pages grow the restored window toward the tail and leave the live view alone', async () => {
    const asked: Array<{ after: string; compact?: boolean; traceEpoch?: string }> = []
    const session = await open({
      historyAfter: async (_id, after, options) => {
        asked.push({ after, compact: options?.compact, traceEpoch: options?.traceEpoch })
        return { messages: range(4, 7), after: formatCursor({ epoch, seq: 7 }) }
      },
    })
    const result = await session.controller.loadLater(revision, { base: 2, messages: range(2, 4) })
    expect(asked).toEqual([{ after: formatCursor({ epoch, seq: 4 }), compact: true, traceEpoch: revision }])
    expect(result?.kind).toBe('restored')
    if (result?.kind === 'restored') {
      expect(result.page.base).toBe(2)
      expect(texts(result.page.messages)).toEqual(['m2', 'm3', 'm4', 'm5', 'm6'])
    }
    expect(session.controller.current().base).toBe(10)
    session.close()
  })

  test('a window that already reaches the tail reads nothing forward', async () => {
    let reads = 0
    const session = await open({ historyAfter: async () => {reads++; return { messages: [], after: null }} })
    expect(await session.controller.loadLater(revision, { base: 8, messages: range(8, 10) })).toBeUndefined()
    expect(reads).toBe(0)
    session.close()
  })

  test('a page before a restored window apart from the tail extends the window', async () => {
    const session = await open({ history: async () => ({ messages: range(1, 2), before: formatCursor({ epoch, seq: 1 }) }) })
    const result = await session.controller.loadEarlier(revision, { base: 2, messages: range(2, 4) })
    expect(result?.kind).toBe('restored')
    if (result?.kind === 'restored') {expect(texts(result.page.messages)).toEqual(['m1', 'm2', 'm3'])}
    expect(session.controller.current().base).toBe(10)
    session.close()
  })

  test('a page before a restored window that met the tail joins the live view once, without repeating messages', async () => {
    const asked: Array<string> = []
    const session = await open({
      history: async (_id, before) => {
        asked.push(before)
        return { messages: range(5, 8), before: formatCursor({ epoch, seq: 5 }) }
      },
    })
    const result = await session.controller.loadEarlier(revision, { base: 8, messages: range(8, 12) })
    expect(asked).toEqual([formatCursor({ epoch, seq: 8 })])
    expect(result).toEqual({ kind: 'main' })
    const { base, view } = session.controller.current()
    expect(base).toBe(5)
    expect(texts(view.messages)).toEqual(['m5', 'm6', 'm7', 'm8', 'm9', 'm10', 'm11'])
    session.close()
  })

  test('a read that fails can be retried, and a cursor the server cannot continue reloads the snapshot instead', async () => {
    let failure: Error = new TypeError('Failed to fetch')
    const session = await open({ history: async () => {throw failure} })
    expect(await session.controller.loadEarlier(revision)).toEqual({ kind: 'failed' })
    expect(session.warnings).toEqual(['Loading history failed'])
    failure = new ApiError(409, 'stale-cursor', 'stale')
    const gets = session.gets()
    expect(await session.controller.loadEarlier(revision)).toBeUndefined()
    for (let tries = 0; tries < 50 && session.gets() === gets; tries++) {await Bun.sleep(1)}
    expect(session.gets()).toBeGreaterThan(gets)
    session.close()
  })

  test('a read for another revision is not made', async () => {
    let reads = 0
    const session = await open({ history: async () => {reads++; return { messages: [], before: null }} })
    expect(await session.controller.loadEarlier('r0')).toBeUndefined()
    expect(reads).toBe(0)
    session.close()
  })
})

describe('a first page read early', () => {
  test('is the first snapshot, so the page asks for none of its own', async () => {
    const plain = await open({})
    plain.close()
    const session = await open({}, Promise.resolve({ ...plain.snapshot, draft: 'from the early read' }))
    expect(session.gets()).toBe(0)
    expect(session.controller.current().snapshot?.draft).toBe('from the early read')
    session.close()
  })

  test('that failed leaves the page to read the snapshot itself', async () => {
    const session = await open({}, Promise.resolve(undefined))
    expect(session.gets()).toBe(1)
    session.close()
  })
})

test('an idle reconnect revalidates the pending reply before resuming, without waiting for another event', async () => {
  for (const current of ['original', 'newer']) {
    const abort = new AbortController()
    const states: Array<SessionLoad> = []
    let attempts = 0
    const sync = createSessionSync({
      sessionId: 's1', signal: abort.signal,
      onLoad: load => states.push(load), onMoved: () => {}, wait: async () => true,
      client: {
        async get() {
          const resultId = attempts === 0 ? 'original' : current
          return {
            session: { id: 's1', project: '.', cwd: '/workspace', title: 'Idle' }, draft: '', traceEpoch: revision,
            cursor: formatCursor({ epoch, seq: 2 }), history: { before: null }, view: { ...createSessionView(), resultId },
          }
        },
        async *events(): AsyncGenerator<StreamedRecord> {
          if (++attempts === 1) {throw new TypeError('offline')}
          abort.abort()
          for (const record of [] as Array<StreamedRecord>) {yield record}
        },
        history: async () => ({ messages: [], before: null }), historyAfter: async () => ({ messages: [], after: null }),
      },
    })
    await sync.start()
    expect(states.flatMap(load => load.status === 'ready' ? [load.reconnecting ? 'offline' : load.view.resultId] : [])).toEqual(['original', 'offline', current])
  }
})
