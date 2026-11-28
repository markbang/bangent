import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readUIMessageStream, type UIMessage, type UIMessageChunk } from 'ai'
import { createChatApp } from '../server/app'
import { createFakePiProvider } from '../server/chat/fake-pi'
import { RunStore } from '../server/chat/run-store'
import { AttachmentStore, MAX_ATTACHMENT_BYTES } from '../server/attachments/attachment-store'
import { SessionStore } from '../server/sessions/session-store'
import { signedIn, testOwner } from './auth/helpers'

const owner = await testOwner()

type SseEvent = { id: string; chunk: UIMessageChunk }

const userMessage = (text: string): UIMessage => ({ id: 'u1', role: 'user', parts: [{ type: 'text', text }] })

const stores: Array<RunStore | SessionStore | AttachmentStore> = []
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
  const app = signedIn(createChatApp({ auth: owner.auth, provider, store, heartbeatMs }), owner.session)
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
    expect(response.headers.get('cache-control')).toBe('no-cache, no-transform')
    expect(response.headers.get('x-accel-buffering')).toBe('no')
    expect(response.headers.get('content-encoding')).toBeNull()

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
    const app = signedIn(
      createChatApp({
        auth: owner.auth,
        store,
        provider: {
          run(input) {
            models.push(input.model)
            return fake.run(input)
          },
        },
      }),
      owner.session,
    )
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

type ErrorBody = { error: { code: string; message: string } }

function setupSessions() {
  const filesRoot = mkdtempSync(join(tmpdir(), 'bangent-api-files-'))
  tempDirs.push(filesRoot)
  for (const file of ['AGENTS.md', 'docs/agents.md', 'node_modules/x/index.js']) {
    mkdirSync(join(filesRoot, file, '..'), { recursive: true })
    writeFileSync(join(filesRoot, file), '')
  }
  const path = tempDbPath()
  const attachmentsRoot = join(path, '..', 'attachments')
  const start = () => {
    const store = new RunStore({ path })
    const sessions = new SessionStore({ path })
    const attachments = new AttachmentStore({ path, root: attachmentsRoot })
    stores.push(store, sessions, attachments)
    const app = signedIn(createChatApp({ auth: owner.auth, provider: createFakePiProvider({ delayMs: 1 }), store, sessions, filesRoot, attachments }), owner.session)
    const call = (method: string, path: string, body?: unknown) =>
      app.fetch(
        new Request(`http://localhost${path}`, {
          method,
          headers: body === undefined ? {} : { 'content-type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
      )
    const upload = (id: string, file: Blob | string, filename = 'notes.txt') => {
      const form = new FormData()
      if (typeof file === 'string') form.append('file', file)
      else form.append('file', file, filename)
      return app.fetch(new Request(`http://localhost/api/sessions/${id}/attachments`, { method: 'POST', body: form }))
    }
    const stop = () => {
      store.close()
      sessions.close()
      attachments.close()
    }
    return { call, upload, stop }
  }
  return { ...start(), start, attachmentsRoot }
}

const codeOf = async (response: Response) => ((await response.json()) as ErrorBody).error.code

async function createdSession(call: (method: string, path: string, body?: unknown) => Response | Promise<Response>) {
  return ((await (await call('POST', '/api/sessions')).json()) as { session: { id: string; title: string } }).session
}

type AttachmentBody = { attachment: { id: string; filename: string; mediaType: string; size: number; url: string } }

describe('session titles over the API', () => {
  const first = 'please refactor the session store so that titles persist across restarts'
  const firstTitle = 'please refactor the session store so that titles…'

  test('auto-title sets the title once; PATCH renames; an empty title falls back to the automatic one', async () => {
    const { call } = setupSessions()
    const session = await createdSession(call)
    const auto = await call('POST', `/api/sessions/${session.id}/auto-title`, { text: first })
    expect(auto.status).toBe(200)
    expect(await auto.json()).toEqual({ session: { id: session.id, title: firstTitle } })
    expect(await (await call('POST', `/api/sessions/${session.id}/auto-title`, { text: 'second' })).json()).toEqual({
      session: { id: session.id, title: firstTitle },
    })

    expect(await (await call('PATCH', `/api/sessions/${session.id}`, { title: 'Store refactor' })).json()).toEqual({
      session: { id: session.id, title: 'Store refactor' },
    })
    expect(((await (await call('GET', '/api/sessions')).json()) as { sessions: unknown[] }).sessions).toContainEqual({
      id: session.id,
      title: 'Store refactor',
      hasMessages: false,
    })
    expect(await (await call('PATCH', `/api/sessions/${session.id}`, { title: '' })).json()).toEqual({
      session: { id: session.id, title: firstTitle },
    })
  })

  test('unknown sessions are 404 and bad titles are 400 invalid-title', async () => {
    const { call } = setupSessions()
    const session = await createdSession(call)
    const missingPatch = await call('PATCH', '/api/sessions/session-missing', { title: 'x' })
    expect([missingPatch.status, await codeOf(missingPatch)]).toEqual([404, 'session-not-found'])
    const missingAuto = await call('POST', '/api/sessions/session-missing/auto-title', { text: 'x' })
    expect([missingAuto.status, await codeOf(missingAuto)]).toEqual([404, 'session-not-found'])

    for (const title of [42, null, 'x'.repeat(201)]) {
      const response = await call('PATCH', `/api/sessions/${session.id}`, { title })
      expect([response.status, await codeOf(response)]).toEqual([400, 'invalid-title'])
    }
    expect((await call('PATCH', `/api/sessions/${session.id}`, { title: 'x'.repeat(200) })).status).toBe(200)
    expect((await call('POST', `/api/sessions/${session.id}/auto-title`, { text: 'x'.repeat(100_001) })).status).toBe(400)
  })
})

describe('attachments over the API', () => {
  test('upload returns a reference whose URL serves the same bytes, only under its own session', async () => {
    const { call, upload } = setupSessions()
    const session = await createdSession(call)
    const other = await createdSession(call)
    const response = await upload(session.id, new Blob(['hello from a file'], { type: 'text/plain' }), '../../notes.txt')
    expect(response.status).toBe(201)
    const { attachment } = (await response.json()) as AttachmentBody
    expect(attachment).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      filename: 'notes.txt',
      mediaType: 'text/plain',
      size: 17,
      url: `/api/sessions/${session.id}/attachments/${attachment.id}`,
    })

    const fetched = await call('GET', attachment.url)
    expect(fetched.status).toBe(200)
    expect(fetched.headers.get('content-type')).toBe('text/plain')
    expect(fetched.headers.get('content-disposition')).toStartWith('attachment; filename="notes.txt"')
    expect(fetched.headers.get('x-content-type-options')).toBe('nosniff')
    expect(await fetched.text()).toBe('hello from a file')

    const wrong = await call('GET', `/api/sessions/${other.id}/attachments/${attachment.id}`)
    expect([wrong.status, await codeOf(wrong)]).toEqual([404, 'attachment-not-found'])
    expect((await call('GET', `/api/sessions/${session.id}/attachments/${crypto.randomUUID()}`)).status).toBe(404)
  })

  test('rejects a missing file, an unknown session and a file over 10 MB', async () => {
    const { call, upload, attachmentsRoot } = setupSessions()
    const session = await createdSession(call)
    const notFile = await upload(session.id, 'just text')
    expect([notFile.status, await codeOf(notFile)]).toEqual([400, 'invalid-attachment'])
    const missing = await upload('session-missing', new Blob(['x']))
    expect([missing.status, await codeOf(missing)]).toEqual([404, 'session-not-found'])

    const oversize = await upload(session.id, new Blob([new Uint8Array(MAX_ATTACHMENT_BYTES + 1)]), 'big.bin')
    expect(oversize.status).toBe(413)
    const body = (await oversize.json()) as ErrorBody
    expect(body.error).toEqual({ code: 'attachment-too-large', message: 'The file is 10.0 MB; the maximum is 10 MB.' })
    expect(existsSync(join(attachmentsRoot, session.id))).toBe(false)
  })

  test('deleting a session removes its attachments', async () => {
    const { call, upload, attachmentsRoot } = setupSessions()
    const session = await createdSession(call)
    const { attachment } = (await (await upload(session.id, new Blob(['bye']))).json()) as AttachmentBody
    expect(existsSync(join(attachmentsRoot, session.id, attachment.id))).toBe(true)
    expect((await call('DELETE', `/api/sessions/${session.id}`)).status).toBe(200)
    expect(existsSync(join(attachmentsRoot, session.id))).toBe(false)
    expect((await call('GET', attachment.url)).status).toBe(404)
  })

  test('an app without an attachment store answers 503', async () => {
    const { get } = setup()
    expect((await get('/api/sessions/session-x/attachments/abc')).status).toBe(503)
  })

  test('after a restart on the same database and root, title, messages and attachment bytes are intact', async () => {
    const { call, upload, stop, start } = setupSessions()
    const session = await createdSession(call)
    await call('POST', `/api/sessions/${session.id}/auto-title`, { text: 'attach the release notes' })
    const { attachment } = (await (await upload(session.id, new Blob(['v1 notes'], { type: 'text/markdown' }), 'notes.md')).json()) as AttachmentBody
    const messages: UIMessage[] = [
      {
        id: 'u1',
        role: 'user',
        parts: [
          { type: 'text', text: 'attach the release notes' },
          { type: 'file', mediaType: attachment.mediaType, filename: attachment.filename, url: attachment.url },
        ],
      },
    ]
    expect((await call('PUT', `/api/sessions/${session.id}`, { messages, draft: '', model: 'gpt-5.1' })).status).toBe(200)
    stop()

    const after = start()
    const state = (await (await after.call('GET', `/api/sessions/${session.id}`)).json()) as { session: unknown; messages: UIMessage[] }
    expect(state.session).toEqual({ id: session.id, title: 'attach the release notes' })
    expect(state.messages).toEqual(messages)
    const fetched = await after.call('GET', attachment.url)
    expect(fetched.headers.get('content-type')).toBe('text/markdown')
    expect(await fetched.text()).toBe('v1 notes')
  })
})

describe('/api/sessions', () => {
  const answered: UIMessage[] = [
    userMessage('persist me'),
    { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: 'You said: persist me', state: 'done' }] },
  ]

  test('create, save state, read it back, list newest first, delete', async () => {
    const { call } = setupSessions()
    const created = await call('POST', '/api/sessions')
    expect(created.status).toBe(201)
    const { session } = (await created.json()) as { session: { id: string; title: string } }
    expect(session.title).toBe('Untitled')

    const fresh = (await (await call('GET', `/api/sessions/${session.id}`)).json()) as Record<string, unknown>
    expect(fresh).toEqual({ session, messages: [], draft: '', model: 'claude-sonnet-4.5' })

    const put = await call('PUT', `/api/sessions/${session.id}`, { messages: answered, draft: 'next question', model: 'gpt-5.1' })
    expect(put.status).toBe(200)
    const state = { session: { ...session, title: 'persist me' }, messages: answered, draft: 'next question', model: 'gpt-5.1' }
    expect(await put.json()).toEqual(state)
    expect(await (await call('GET', `/api/sessions/${session.id}`)).json()).toEqual(state)

    const second = ((await (await call('POST', '/api/sessions', { title: 'Second', model: 'deepseek-v3.2' })).json()) as { session: { id: string } }).session
    expect(((await (await call('GET', '/api/sessions')).json()) as { sessions: { id: string }[] }).sessions.map((entry) => entry.id)).toEqual([
      second.id,
      session.id,
    ])

    expect(await (await call('DELETE', `/api/sessions/${session.id}`)).json()).toEqual({ ok: true })
    const gone = await call('GET', `/api/sessions/${session.id}`)
    expect(gone.status).toBe(404)
    expect(((await gone.json()) as ErrorBody).error.code).toBe('session-not-found')
    expect((await call('DELETE', `/api/sessions/${session.id}`)).status).toBe(404)
  })

  test('a session survives a restart of both stores and the app on the same database', async () => {
    const path = tempDbPath()
    const filesRoot = mkdtempSync(join(tmpdir(), 'bangent-api-files-'))
    tempDirs.push(filesRoot)
    const start = () => {
      const store = new RunStore({ path })
      const sessions = new SessionStore({ path })
      stores.push(store, sessions)
      const app = signedIn(createChatApp({ auth: owner.auth, provider: createFakePiProvider({ delayMs: 1 }), store, sessions, filesRoot }), owner.session)
      const call = (method: string, url: string, body?: unknown) =>
        app.fetch(
          new Request(`http://localhost${url}`, {
            method,
            headers: body === undefined ? {} : { 'content-type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body),
          }),
        )
      return { store, sessions, call }
    }

    const before = start()
    const { session } = (await (await before.call('POST', '/api/sessions')).json()) as { session: { id: string; title: string } }
    const state = { messages: answered, draft: 'ask again after the restart', model: 'deepseek-v3.2' }
    expect((await before.call('PUT', `/api/sessions/${session.id}`, state)).status).toBe(200)
    before.store.close()
    before.sessions.close()

    const after = start()
    const restored = await after.call('GET', `/api/sessions/${session.id}`)
    expect(restored.status).toBe(200)
    expect(await restored.json()).toEqual({ session: { ...session, title: 'persist me' }, ...state })
    const listed = (await (await after.call('GET', '/api/sessions')).json()) as { sessions: { id: string; title: string; hasMessages: boolean }[] }
    expect(listed.sessions).toContainEqual({ id: session.id, title: 'persist me', hasMessages: true })
  })

  test('unknown and malformed ids', async () => {
    const { call } = setupSessions()
    const unknown = await call('PUT', '/api/sessions/session-missing', { messages: [], draft: '', model: 'gpt-5.1' })
    expect(unknown.status).toBe(404)
    expect(((await unknown.json()) as ErrorBody).error.code).toBe('session-not-found')

    const malformed = await call('GET', `/api/sessions/${'x'.repeat(81)}`)
    expect(malformed.status).toBe(400)
    expect(((await malformed.json()) as ErrorBody).error.code).toBe('invalid-session-id')
    expect((await call('GET', '/api/sessions/bad.id')).status).toBe(400)
  })

  test('PUT validates model, draft and messages', async () => {
    const { call } = setupSessions()
    const { session } = (await (await call('POST', '/api/sessions')).json()) as { session: { id: string } }
    const put = async (body: unknown) => {
      const response = await call('PUT', `/api/sessions/${session.id}`, body)
      return { status: response.status, code: response.ok ? undefined : ((await response.json()) as ErrorBody).error.code }
    }
    expect(await put({ messages: [], draft: '', model: 'not a model!' })).toEqual({ status: 400, code: 'invalid-model' })
    expect(await put({ messages: [], model: 'gpt-5.1' })).toEqual({ status: 400, code: 'invalid-draft' })
    expect(await put({ messages: [], draft: 'x'.repeat(100_001), model: 'gpt-5.1' })).toEqual({ status: 400, code: 'invalid-draft' })
    expect(await put({ messages: 'nope', draft: '', model: 'gpt-5.1' })).toEqual({ status: 400, code: 'invalid-messages' })
    expect(await put({ messages: [{ id: 'u', role: 'user', parts: [{ type: 'bogus' }] }], draft: '', model: 'gpt-5.1' })).toEqual({
      status: 400,
      code: 'invalid-messages',
    })
    expect(await put({ messages: [], draft: 'x'.repeat(100_000), model: 'gpt-5.1' })).toEqual({ status: 200, code: undefined })
  })

  test('an app without a session store answers 503 and still serves chat', async () => {
    const { post, get } = setup()
    const response = await get('/api/sessions')
    expect(response.status).toBe(503)
    expect(((await response.json()) as ErrorBody).error.code).toBe('unavailable')
    expect((await get('/api/files')).status).toBe(503)

    const message = await reconstruct(await collect(await post({ messages: [userMessage('no sessions here')] })))
    expect(message.parts.filter((part) => part.type === 'text')).toEqual([
      expect.objectContaining({ text: 'You said: no sessions here' }),
    ])
  })
})

describe('GET /api/files', () => {
  test('lists and filters files under the root', async () => {
    const { call } = setupSessions()
    expect(await (await call('GET', '/api/files')).json()).toEqual({ files: ['AGENTS.md', 'docs/agents.md'] })
    expect(await (await call('GET', '/api/files?q=docs')).json()).toEqual({ files: ['docs/agents.md'] })
    expect(await (await call('GET', '/api/files?q=zzz-nothing')).json()).toEqual({ files: [] })
  })

  test('rejects traversal and absolute queries with 400 invalid-query', async () => {
    const { call } = setupSessions()
    for (const q of ['../', '/etc/passwd', 'docs/../..']) {
      const response = await call('GET', `/api/files?q=${encodeURIComponent(q)}`)
      expect(response.status).toBe(400)
      expect(((await response.json()) as ErrorBody).error.code).toBe('invalid-query')
    }
  })
})
