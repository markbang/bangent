import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readUIMessageStream, type UIMessage, type UIMessageChunk } from 'ai'
import { createChatApp } from '../server/app'
import { createFakePiProvider } from '../server/chat/fake-pi'
import { RunStore } from '../server/chat/run-store'

type SseEvent = { id: string; chunk: UIMessageChunk }

const userMessage = (text: string): UIMessage => ({ id: 'u1', role: 'user', parts: [{ type: 'text', text }] })

const stores: RunStore[] = []
const tempDirs: string[] = []

afterEach(() => {
  for (const store of stores.splice(0)) store.close()
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'bangent-chat-'))
  tempDirs.push(dir)
  return join(dir, 'bangent.sqlite')
}

function setup({ path = ':memory:', delayMs = 5, heartbeatMs }: { path?: string; delayMs?: number; heartbeatMs?: number } = {}) {
  const provider = createFakePiProvider({ delayMs })
  const store = new RunStore({ path })
  stores.push(store)
  const app = createChatApp({ provider, store, heartbeatMs })
  const post = (body: unknown, headers: Record<string, string> = {}, query = '') =>
    app.fetch(
      new Request(`http://localhost/api/chat${query}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      }),
    )
  const get = (path: string, headers: Record<string, string> = {}) =>
    app.fetch(new Request(`http://localhost${path}`, { headers }))
  return { provider, store, post, get }
}

async function* sseEvents(response: Response): AsyncGenerator<SseEvent> {
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return
      buffer += value
      let end: number
      while ((end = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, end)
        buffer = buffer.slice(end + 2)
        if (block.split('\n').every((line) => line.startsWith(':'))) continue
        const field = (name: string) =>
          block
            .split('\n')
            .filter((line) => line.startsWith(`${name}: `))
            .map((line) => line.slice(name.length + 2))
            .join('\n')
        yield { id: field('id'), chunk: JSON.parse(field('data')) as UIMessageChunk }
      }
    }
  } finally {
    await reader.cancel()
  }
}

async function collect(response: Response, limit = Infinity): Promise<SseEvent[]> {
  const events: SseEvent[] = []
  if (limit === 0) return events
  for await (const event of sseEvents(response)) {
    events.push(event)
    if (events.length >= limit) break
  }
  return events
}

async function reconstruct(events: SseEvent[]): Promise<UIMessage> {
  const stream = new ReadableStream<UIMessageChunk>({
    start(controller) {
      for (const { chunk } of events) controller.enqueue(chunk)
      controller.close()
    },
  })
  let last: UIMessage | undefined
  for await (const message of readUIMessageStream({ stream, terminateOnError: true })) last = message
  if (!last) throw new Error('stream produced no message')
  return last
}

const seqOf = (id: string) => Number(id.split(':')[1])

describe('POST /api/chat', () => {
  test('streams a full answer as UIMessage chunks over SSE', async () => {
    const { post } = setup()
    const response = await post({ messages: [userMessage('hello wire')] })

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toStartWith('text/event-stream')
    expect(response.headers.get('x-vercel-ai-ui-message-stream')).toBe('v1')

    const events = await collect(response)
    expect(events.map((event) => seqOf(event.id))).toEqual(events.map((_, index) => index + 1))

    const message = await reconstruct(events)
    expect(message.role).toBe('assistant')
    expect(message.parts.filter((part) => part.type === 'text')).toEqual([
      expect.objectContaining({ type: 'text', text: 'You said: hello wire', state: 'done' }),
    ])
  })

  test('a dropped stream resumed from Last-Event-ID equals the uninterrupted stream', async () => {
    const { provider, post } = setup()
    const body = { messages: [userMessage('resume me without duplicates')] }

    const full = await reconstruct(await collect(await post(body)))

    const head = await collect(await post(body), 3)
    expect(head).toHaveLength(3)
    await provider.waitForIdle()

    const lastId = head.at(-1)!.id
    const tail = await collect(await post(body, { 'last-event-id': lastId }))
    expect(tail.length).toBeGreaterThan(0)
    expect(seqOf(tail[0]!.id)).toBe(seqOf(lastId) + 1)

    const ids = [...head, ...tail].map((event) => event.id)
    expect(new Set(ids).size).toBe(ids.length)

    const resumed = await reconstruct([...head, ...tail])
    expect(resumed.parts).toEqual(full.parts)
  })

  test('rejects an unknown part type', async () => {
    const { post } = setup()
    const response = await post({ messages: [{ id: 'u1', role: 'user', parts: [{ type: 'bogus', text: 'x' }] }] })

    expect(response.status).toBe(400)
    const body = (await response.json()) as { error: { code: string; message: string } }
    expect(body.error.code).toBe('invalid-messages')
    expect(body.error.message).toContain('bogus')
  })

  test('rejects a cursor past the run and a malformed cursor', async () => {
    const { provider, post } = setup()
    const events = await collect(await post({ messages: [userMessage('cursor')] }))
    await provider.waitForIdle()
    const [runId, lastSeq] = events.at(-1)!.id.split(':')

    const outOfRange = await post({}, { 'last-event-id': `${runId}:${Number(lastSeq) + 1000}` })
    expect(outOfRange.status).toBe(409)
    expect(((await outOfRange.json()) as { error: { code: string } }).error.code).toBe('cursor-out-of-range')

    const malformed = await post({}, {}, '?lastEventId=nope')
    expect(malformed.status).toBe(400)
    expect(((await malformed.json()) as { error: { code: string } }).error.code).toBe('invalid-cursor')
  })

  test('passes the picked model to the sandbox run without changing the answer', async () => {
    const fake = createFakePiProvider({ delayMs: 1 })
    const models: (string | undefined)[] = []
    const store = new RunStore({ path: ':memory:' })
    stores.push(store)
    const app = createChatApp({
      store,
      provider: {
        run(input) {
          models.push(input.model)
          return fake.run(input)
        },
      },
    })
    const post = (body: unknown) =>
      app.fetch(new Request('http://localhost/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }))

    const picked = await reconstruct(await collect(await post({ messages: [userMessage('which model')], model: 'gpt-5.1' })))
    const unpicked = await reconstruct(await collect(await post({ messages: [userMessage('which model')] })))
    expect(models).toEqual(['gpt-5.1', undefined])
    expect(picked.parts).toEqual(unpicked.parts)

    const invalid = await post({ messages: [userMessage('x')], model: 42 })
    expect(invalid.status).toBe(400)
    expect(((await invalid.json()) as { error: { code: string } }).error.code).toBe('invalid-model')
  })
})

describe('fake scenarios', () => {
  test('a tool prompt streams one dynamic edit tool part with its diff, then the summary text', async () => {
    const { post } = setup({ delayMs: 1 })
    const response = await post({ id: 'chat-tool', messages: [userMessage('diff: update the editor route')] })
    expect(response.headers.get('x-run-id')).toMatch(/^[A-Za-z0-9_-]+$/)

    const message = await reconstruct(await collect(response))
    const tools = message.parts.filter((part) => part.type === 'dynamic-tool')
    expect(tools).toHaveLength(1)
    const tool = tools[0]!
    expect(tool).toMatchObject({ toolName: 'edit', state: 'output-available' })
    expect(tool.input).toMatchObject({ command: 'apply_patch', path: 'apps/web/src/routes/index.tsx', additions: 18, deletions: 4 })
    const diff = (tool.output as { diff?: unknown }).diff
    expect(typeof diff).toBe('string')
    expect((diff as string).split('\n')).toHaveLength(40)
    expect(message.parts.filter((part) => part.type === 'text').map((part) => part.text)).toEqual(['Updated the editor route.'])
  })

  test('a trace prompt streams four tool parts in order, the last one failed, then the summary text', async () => {
    const { post } = setup({ delayMs: 1 })
    const message = await reconstruct(await collect(await post({ id: 'chat-trace', messages: [userMessage('trace: run the checks')] })))
    const tools = message.parts.filter((part) => part.type === 'dynamic-tool')
    expect(tools.map((tool) => [tool.toolName, tool.state])).toEqual([
      ['bash', 'output-available'],
      ['read', 'output-available'],
      ['edit', 'output-available'],
      ['bash', 'output-error'],
    ])
    expect(tools.map((tool) => tool.input)).toEqual([
      { command: 'bun test' },
      { path: 'apps/web/src/chat/diff-view.tsx' },
      { command: 'apply_patch', path: 'apps/web/src/routes/index.tsx', additions: 18, deletions: 4 },
      { command: 'bun run lint' },
    ])
    expect(typeof (tools[2]!.output as { diff?: unknown }).diff).toBe('string')
    expect(message.parts.filter((part) => part.type === 'text').map((part) => part.text)).toEqual(['Ran 4 tools.'])
  })

  test('a fail prompt errors on the first run for a chat and succeeds on retry', async () => {
    const { post } = setup({ delayMs: 1 })
    const body = { id: 'chat-fail', messages: [userMessage('fail this once')] }

    const first = await collect(await post(body))
    expect(first.map((event) => event.chunk)).toContainEqual({ type: 'error', errorText: 'The stub model failed on purpose.' })
    await expect(reconstruct(first)).rejects.toThrow('The stub model failed on purpose.')

    const retry = await reconstruct(await collect(await post(body)))
    expect(retry.parts.filter((part) => part.type === 'text')).toEqual([
      expect.objectContaining({ text: 'You said: fail this once', state: 'done' }),
    ])
  })
})

describe('GET /api/chat/:runId', () => {
  test('replays only chunks after the cursor', async () => {
    const { provider, post, get } = setup()
    const events = await collect(await post({ messages: [userMessage('get resume')] }))
    await provider.waitForIdle()
    const runId = events[0]!.id.split(':')[0]

    const replay = await collect(await get(`/api/chat/${runId}`, { 'last-event-id': `${runId}:4` }))
    expect(replay).toEqual(events.slice(4))

    const atEnd = await get(`/api/chat/${runId}`, { 'last-event-id': events.at(-1)!.id })
    expect(atEnd.status).toBe(200)
    expect(await collect(atEnd)).toEqual([])
  })

  test('/stream is an alias of the resume route', async () => {
    const { provider, post, get } = setup()
    const response = await post({ messages: [userMessage('alias')] })
    const runId = response.headers.get('x-run-id')!
    const events = await collect(response)
    await provider.waitForIdle()

    expect(await collect(await get(`/api/chat/${runId}/stream?cursor=${runId}:0`))).toEqual(events)
  })
})

describe('persistence', () => {
  test('a run replays from its cursor after the store restarts, with equal parts', async () => {
    const path = tempDbPath()
    const before = setup({ path })
    const events = await collect(await before.post({ messages: [userMessage('survive a restart')] }))
    await before.provider.waitForIdle()
    const full = await reconstruct(events)
    const runId = events[0]!.id.split(':')[0]!
    before.store.close()

    const after = setup({ path })
    const replay = await collect(await after.get(`/api/chat/${runId}?cursor=${runId}:0`))
    expect(replay).toEqual(events)
    expect((await reconstruct(replay)).parts).toEqual(full.parts)

    const head = events.slice(0, 3)
    const tail = await collect(await after.get(`/api/chat/${runId}`, { 'last-event-id': head.at(-1)!.id }))
    expect((await reconstruct([...head, ...tail])).parts).toEqual(full.parts)
  })
})

describe('SSE heartbeat', () => {
  test('a slow run gets ping comments and still parses as the full answer', async () => {
    const { post } = setup({ delayMs: 60, heartbeatMs: 10 })
    const response = await post({ messages: [userMessage('slow and steady')] })
    const body = await response.text()
    expect(body).toContain(': ping\n\n')

    const events = await collect(new Response(body))
    expect(events.map((event) => seqOf(event.id))).toEqual(events.map((_, index) => index + 1))
    const message = await reconstruct(events)
    expect(message.parts.filter((part) => part.type === 'text')).toEqual([
      expect.objectContaining({ type: 'text', text: 'You said: slow and steady', state: 'done' }),
    ])
    expect(body.slice(body.lastIndexOf('data: '))).not.toContain(': ping')
  })
})
