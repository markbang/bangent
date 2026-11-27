import { safeValidateUIMessages, UI_MESSAGE_STREAM_HEADERS, type UIMessage } from 'ai'
import { Hono, type Context } from 'hono'
import { streamSSE } from 'hono/streaming'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { initialPiMapState, mapPiEvent } from './chat/map-pi-event'
import type { RunStore } from './chat/run-store'
import type { SandboxProvider } from './chat/types'
import { InvalidFileQueryError, listFiles } from './files/list-files'
import type { SessionStore } from './sessions/session-store'

type ErrorCode =
  | 'invalid-cursor'
  | 'run-not-found'
  | 'cursor-out-of-range'
  | 'invalid-messages'
  | 'invalid-model'
  | 'invalid-draft'
  | 'invalid-session-id'
  | 'session-not-found'
  | 'invalid-query'
  | 'unavailable'
  | 'not-found'
  | 'internal'

class ApiError extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message)
  }
}

const knownPartTypes = new Set([
  'text',
  'reasoning',
  'source-url',
  'source-document',
  'file',
  'reasoning-file',
  'dynamic-tool',
  'custom',
  'step-start',
  'steering-message',
])

const isKnownPartType = (type: unknown) =>
  typeof type === 'string' && (knownPartTypes.has(type) || type.startsWith('data-') || type.startsWith('tool-'))

const runIdPattern = /^[A-Za-z0-9_-]+$/
const modelPattern = /^[A-Za-z0-9._:-]{1,64}$/
const sessionIdPattern = /^[A-Za-z0-9_-]{1,80}$/
const maxDraftLength = 100_000

type Cursor = { runId: string; seq: number }

function parseCursor(raw: string): Cursor {
  const match = /^([^:]*):(.*)$/.exec(raw.trim())
  const runId = match?.[1] ?? ''
  const seqText = match?.[2] ?? ''
  if (!runIdPattern.test(runId) || !/^\d+$/.test(seqText) || !Number.isSafeInteger(Number(seqText))) {
    throw new ApiError(400, 'invalid-cursor', `Cursor "${raw}" must be "<runId>:<seq>" with a non-negative integer seq.`)
  }
  return { runId, seq: Number(seqText) }
}

function cursorFrom(c: Context): Cursor | undefined {
  const raw = c.req.header('last-event-id') ?? c.req.query('lastEventId') ?? c.req.query('cursor')
  return raw === undefined ? undefined : parseCursor(raw)
}

type ChatRequest = { chatId: string | undefined; messages: UIMessage[]; model: string | undefined }

async function readJson(c: Context, code: ErrorCode, shape: string): Promise<Record<string, unknown>> {
  let body: unknown
  try {
    body = await c.req.json()
  } catch {
    throw new ApiError(400, code, `Body must be JSON: ${shape}.`)
  }
  return body !== null && typeof body === 'object' ? (body as Record<string, unknown>) : {}
}

function assertModel(model: unknown): asserts model is string {
  if (typeof model !== 'string' || !modelPattern.test(model)) {
    throw new ApiError(400, 'invalid-model', `"model" must be a model id like "claude-sonnet-4.5", got ${JSON.stringify(model)}.`)
  }
}

async function validateMessages(messages: unknown, { allowEmpty = false } = {}): Promise<UIMessage[]> {
  if (!Array.isArray(messages)) {
    throw new ApiError(400, 'invalid-messages', 'Body must contain "messages" as an array of UIMessage.')
  }
  messages.forEach((message, index) => {
    const parts = (message as { parts?: unknown } | null)?.parts
    if (!Array.isArray(parts)) return
    parts.forEach((part, partIndex) => {
      const type = (part as { type?: unknown } | null)?.type
      if (!isKnownPartType(type)) {
        throw new ApiError(400, 'invalid-messages', `messages[${index}].parts[${partIndex}] has unknown type ${JSON.stringify(type)}.`)
      }
    })
  })
  if (allowEmpty && messages.length === 0) return []
  const result = await safeValidateUIMessages({ messages })
  if (!result.success) {
    const detail = result.error.message.split('\n')[0]
    throw new ApiError(400, 'invalid-messages', `messages are not valid UIMessage[]: ${detail}`)
  }
  return result.data
}

async function parseChatRequest(c: Context): Promise<ChatRequest> {
  const { messages, id, model } = await readJson(c, 'invalid-messages', '{ "messages": UIMessage[] }')
  if (!Array.isArray(messages)) {
    throw new ApiError(400, 'invalid-messages', 'Body must contain "messages" as an array of UIMessage.')
  }
  if (model !== undefined) assertModel(model)
  const chatId = typeof id === 'string' && runIdPattern.test(id) ? id : undefined
  return { chatId, messages: await validateMessages(messages), model }
}

type SessionBody = { messages: UIMessage[]; draft: string; model: string }

async function parseSessionBody(c: Context): Promise<SessionBody> {
  const { messages, draft, model } = await readJson(c, 'invalid-messages', '{ "messages": UIMessage[], "draft": string, "model": string }')
  if (typeof draft !== 'string' || draft.length > maxDraftLength) {
    throw new ApiError(400, 'invalid-draft', `"draft" must be a string of at most ${maxDraftLength} characters.`)
  }
  assertModel(model)
  return { messages: await validateMessages(messages, { allowEmpty: true }), draft, model }
}

function sessionIdFrom(c: Context): string {
  const id = c.req.param('id') ?? ''
  if (!sessionIdPattern.test(id)) {
    throw new ApiError(400, 'invalid-session-id', `Session id ${JSON.stringify(id)} must match ${sessionIdPattern.source}.`)
  }
  return id
}

const sessionNotFound = (id: string) => new ApiError(404, 'session-not-found', `No session ${id}.`)

export type ChatAppOptions = {
  provider: SandboxProvider
  store: RunStore
  /** Interval of the `: ping` SSE comment that keeps idle proxies and Bun from closing a quiet stream. */
  heartbeatMs?: number
  sessions?: SessionStore
  /** Directory `/api/files` lists, read-only. */
  filesRoot?: string
}

export function createChatApp({ provider, store, heartbeatMs = 15_000, sessions, filesRoot }: ChatAppOptions) {
  const app = new Hono()

  const sessionStore = (): SessionStore => {
    if (!sessions) throw new ApiError(503, 'unavailable', 'Sessions are not configured on this server.')
    return sessions
  }

  function startRun({ chatId, messages, model }: ChatRequest): string {
    const runId = crypto.randomUUID()
    store.create(runId)
    void (async () => {
      let state = initialPiMapState(runId)
      try {
        for await (const event of provider.run({ runId, chatId, messages, ...(model === undefined ? {} : { model }) })) {
          const result = mapPiEvent(state, event)
          state = result.state
          for (const chunk of result.chunks) store.append(runId, chunk)
        }
      } catch (error) {
        console.error(`chat run ${runId} failed`, error)
        store.append(runId, { type: 'error', errorText: 'The sandbox run failed.' })
      } finally {
        store.finish(runId)
      }
    })()
    return runId
  }

  function resolveCursor(cursor: Cursor): Cursor {
    if (!store.has(cursor.runId)) throw new ApiError(404, 'run-not-found', `No run ${cursor.runId}.`)
    const lastSeq = store.lastSeq(cursor.runId)
    if (cursor.seq > lastSeq) {
      throw new ApiError(409, 'cursor-out-of-range', `Cursor seq ${cursor.seq} is past the last seq ${lastSeq} of run ${cursor.runId}.`)
    }
    return cursor
  }

  function stream(c: Context, { runId, seq }: Cursor) {
    for (const [name, value] of Object.entries(UI_MESSAGE_STREAM_HEADERS)) c.header(name, value)
    return streamSSE(c, async (sse) => {
      const abort = new AbortController()
      sse.onAbort(() => abort.abort())
      const heartbeat = setInterval(() => {
        if (!sse.closed && !abort.signal.aborted) void sse.write(': ping\n\n')
      }, heartbeatMs)
      heartbeat.unref()
      try {
        for await (const { seq: next, chunk } of store.read(runId, seq, abort.signal)) {
          await sse.writeSSE({ id: `${runId}:${next}`, data: JSON.stringify(chunk) })
        }
      } finally {
        clearInterval(heartbeat)
      }
    })
  }

  app.post('/api/chat', async (c) => {
    const cursor = cursorFrom(c)
    if (cursor) return stream(c, resolveCursor(cursor))
    const runId = startRun(await parseChatRequest(c))
    c.header('x-run-id', runId)
    return stream(c, { runId, seq: 0 })
  })

  const resume = (c: Context, runId: string) => {
    const cursor = cursorFrom(c) ?? { runId, seq: 0 }
    if (cursor.runId !== runId) {
      throw new ApiError(400, 'invalid-cursor', `Cursor run ${cursor.runId} does not match path run ${runId}.`)
    }
    return stream(c, resolveCursor(cursor))
  }

  app.get('/api/chat/:runId', (c) => resume(c, c.req.param('runId')))
  // The AI SDK's default reconnect URL is `${api}/${chatId}/stream`.
  app.get('/api/chat/:runId/stream', (c) => resume(c, c.req.param('runId')))

  app.get('/api/sessions', (c) => c.json({ sessions: sessionStore().list() }))

  app.post('/api/sessions', async (c) => {
    const store = sessionStore()
    const raw = await c.req.text()
    let body: { title?: unknown; model?: unknown } = {}
    if (raw.trim() !== '') {
      try {
        body = (JSON.parse(raw) as typeof body | null) ?? {}
      } catch {
        throw new ApiError(400, 'invalid-messages', 'Body must be empty or JSON: { "title"?: string, "model"?: string }.')
      }
    }
    const { title, model } = body
    if (title !== undefined && (typeof title !== 'string' || title.trim() === '' || title.length > 200)) {
      throw new ApiError(400, 'invalid-messages', '"title" must be a non-empty string of at most 200 characters.')
    }
    if (model !== undefined) assertModel(model)
    return c.json({ session: store.create({ title: title?.trim(), model }) }, 201)
  })

  app.get('/api/sessions/:id', (c) => {
    const id = sessionIdFrom(c)
    const state = sessionStore().get(id)
    if (!state) throw sessionNotFound(id)
    return c.json(state)
  })

  app.put('/api/sessions/:id', async (c) => {
    const store = sessionStore()
    const id = sessionIdFrom(c)
    const body = await parseSessionBody(c)
    if (!store.get(id)) throw sessionNotFound(id)
    return c.json(store.save(id, body))
  })

  app.delete('/api/sessions/:id', (c) => {
    const id = sessionIdFrom(c)
    if (!sessionStore().delete(id)) throw sessionNotFound(id)
    return c.json({ ok: true })
  })

  app.get('/api/files', (c) => {
    if (filesRoot === undefined) throw new ApiError(503, 'unavailable', 'The file listing is not configured on this server.')
    try {
      return c.json({ files: listFiles(c.req.query('q') ?? '', { root: filesRoot }) })
    } catch (error) {
      if (error instanceof InvalidFileQueryError) throw new ApiError(400, 'invalid-query', error.message)
      throw error
    }
  })

  app.notFound((c) => c.json({ error: { code: 'not-found', message: `No route for ${c.req.method} ${c.req.path}.` } }, 404))

  app.onError((error, c) => {
    if (error instanceof ApiError) return c.json({ error: { code: error.code, message: error.message } }, error.status)
    console.error(error)
    return c.json({ error: { code: 'internal', message: 'Internal server error.' } }, 500)
  })

  return app
}
