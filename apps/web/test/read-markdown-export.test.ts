import { expect, spyOn, test } from 'bun:test'
import { createSessionView } from '@bangent/sdk'
import type { AgentMessage, ClientOptions, SessionSnapshot } from '@bangent/sdk'
import { readMarkdownExport } from '../src/chat/read-markdown-export'
import { translator } from '../src/i18n/translate'

const user = (content: string): AgentMessage => ({ role: 'user', timestamp: 1, content })
const snapshot = (messages: Array<AgentMessage>, before: string | null = null): SessionSnapshot => ({
  session: { id: 'chat', title: 'Saved work', project: '.', cwd: '/workspace' },
  draft: 'private unsent draft',
  view: createSessionView({ messages, host: { status: 'running' } }),
  cursor: 'host:19',
  traceEpoch: 'host-2',
  history: { before },
})
const t = translator('en')
const signal = () => new AbortController().signal
const run = (fetch: NonNullable<ClientOptions['fetch']>) => readMarkdownExport('chat', t, signal(), fetch)

async function expectFailure(promise: Promise<unknown>, reason: string) {
  expect(await promise.catch((error: unknown) => error)).toHaveProperty('reason', reason)
}

test('uses one fresh snapshot and a contiguous, same-revision chain, oldest first', async () => {
  const starting = snapshot([user('third; Bearer private-example-123')], 'host:2')
  starting.view.streaming = { role: 'assistant', content: [{ type: 'text', text: 'unsaved reply' }], stopReason: 'pending', timestamp: 4 }
  starting.view.bash = { id: 'in-progress', command: 'unsaved command', output: 'live output' }
  const reads: Array<string> = []
  const result = await run(async (url, init) => {
    reads.push(url)
    expect(init.cache).toBe('no-store')
    if (reads.length === 1) {return Response.json(starting)}
    if (reads.length === 2) {return Response.json({ messages: [user('second')], before: 'host:1' })}
    return Response.json({ messages: [user('first')], before: null })
  })
  expect(reads).toEqual([
    '/api/sessions/chat?compact=1',
    '/api/sessions/chat/history?before=host%3A2&compact=1&traceEpoch=host-2',
    '/api/sessions/chat/history?before=host%3A1&compact=1&traceEpoch=host-2',
  ])
  expect(result.filename).toBe('saved-work.md')
  expect(result.markdown).toBe('# Saved work\n\n## You\n\nfirst\n\n## You\n\nsecond\n\n## You\n\nthird; Bearer [redacted]\n')
})

test('reads full history without AbortSignal.any and releases its deadline and cancellation listener', async () => {
  const any = Object.getOwnPropertyDescriptors(AbortSignal).any
  const clear = spyOn(globalThis, 'clearTimeout')
  const schedule = spyOn(globalThis, 'setTimeout')
  const controller = new AbortController()
  let requestSignal: AbortSignal | undefined
  try {
    Reflect.deleteProperty(AbortSignal, 'any')
    const result = await readMarkdownExport('chat', t, controller.signal, async (url, init) => {
      requestSignal = init.signal ?? undefined
      return url.includes('/history')
        ? Response.json({ messages: [user('first')], before: null }) : Response.json(snapshot([user('last')], 'host:1'))
    })
    expect(result.markdown).toBe('# Saved work\n\n## You\n\nfirst\n\n## You\n\nlast\n')
    const deadline = schedule.mock.calls.findIndex(([, delay]) => delay === 30_000)
    expect(deadline).toBeGreaterThanOrEqual(0)
    expect(clear).toHaveBeenCalledWith(schedule.mock.results[deadline]?.value)
    controller.abort()
    expect(requestSignal?.aborted).toBe(false)
  } finally {
    Object.defineProperty(AbortSignal, 'any', any)
    clear.mockRestore()
    schedule.mockRestore()
  }
})

test('the export deadline aborts an in-flight read without AbortSignal.any', async () => {
  const any = Object.getOwnPropertyDescriptors(AbortSignal).any
  const schedule = spyOn(globalThis, 'setTimeout')
  try {
    Reflect.deleteProperty(AbortSignal, 'any')
    const result = expectFailure(run(async (_url, { signal }) => new Promise<Response>((_resolve, reject) => {
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
    })), 'limit')
    const deadline = schedule.mock.calls.findIndex(([, delay]) => delay === 30_000)
    const expire = schedule.mock.calls[deadline]?.[0]
    if (typeof expire !== 'function') {throw new Error('The export did not schedule a deadline')}
    try {
      expire()
      await result
    } finally {
      clearTimeout(Number(schedule.mock.results[deadline]?.value))
    }
  } finally {
    Object.defineProperty(AbortSignal, 'any', any)
    schedule.mockRestore()
  }
})

test('exports verified empty and single-page snapshots only, without requesting more', async () => {
  let reads = 0
  for (const messages of [[], [user('Only a saved page')]]) {
    const result = await run(async () => {
      reads++
      return Response.json(snapshot(messages))
    })
    expect(result.markdown).toBe(messages.length === 0 ? '# Saved work\n' : '# Saved work\n\n## You\n\nOnly a saved page\n')
  }
  expect(reads).toBe(2)
})

test('does not treat pending trust, rejected startup, cold service, or absent version as empty history', async () => {
  const ready = snapshot([])
  for (const unavailable of [
    { ...ready, traceEpoch: undefined },
    { ...ready, trust: { cwd: '/workspace/untrusted' } },
    { ...ready, cursor: null },
    { ...ready, view: createSessionView({ host: { status: 'exited', error: 'startup failed' } }) },
  ]) {await expectFailure(run(async () => Response.json(unavailable)), 'unavailable')}
  for (const status of [503, 500]) {
    expect(await run(async () => new Response(null, { status })).catch((error: unknown) => error)).toHaveProperty('status', status)
  }
})

test('rejects early completion, zero progress, skipped positions, mixed host cursors and 409', async () => {
  for (const [messages, before] of [
    [[user('only half')], null],
    [[], 'host:2'],
    [[user('wrong range')], 'host:2'],
    [[user('other version')], 'other:1'],
    [[user('one'), user('two'), user('outside the range')], null],
  ] as const) {
    await expectFailure(run(async (url) => url.includes('/history')
      ? Response.json({ messages, before }) : Response.json(snapshot([user('third')], 'host:2'))), 'changed')
  }
  const expired = run(async (url) => url.includes('/history')
    ? new Response(null, { status: 409 }) : Response.json(snapshot([user('third')], 'host:2')))
  expect(await expired.catch((error: unknown) => error)).toHaveProperty('status', 409)
})

test('aborting a pending history read discards a late successful response', async () => {
  const controller = new AbortController()
  const waiting = Promise.withResolvers<void>()
  const pending = Promise.withResolvers<Response>()
  const result = readMarkdownExport('chat', t, controller.signal, async (url) => {
    if (!url.includes('/history')) {return Response.json(snapshot([user('second')], 'host:1'))}
    waiting.resolve()
    return pending.promise
  })
  await waiting.promise
  controller.abort()
  pending.resolve(Response.json({ messages: [user('first')], before: null }))
  expect(await result.catch((error: unknown) => error)).toHaveProperty('name', 'AbortError')
})

test('stops at the total page and decoded byte budgets rather than returning a prefix', async () => {
  let reads = 0
  await expectFailure(run(async () => {
    reads++
    return reads === 1
      ? Response.json(snapshot([user('newest')], 'host:1000'))
      : Response.json({ messages: [user('older')], before: `host:${1001 - reads}` })
  }), 'limit')
  expect(reads).toBe(64)

  const large = user('市'.repeat(1_500_000))
  await expectFailure(run(async (url) => url.includes('/history')
    ? Response.json({ messages: [large], before: null }) : Response.json(snapshot([large], 'host:1'))), 'limit')
})
