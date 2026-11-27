import { safeValidateUIMessages, UI_MESSAGE_STREAM_HEADERS, type UIMessage } from 'ai'
import { Hono, type Context } from 'hono'
import { streamSSE } from 'hono/streaming'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { initialPiMapState, mapPiEvent } from './chat/map-pi-event'
import type { RunStore } from './chat/run-store'
import type { SandboxProvider } from './chat/types'

type ErrorCode =
  | 'invalid-cursor'
  | 'run-not-found'
  | 'cursor-out-of-range'
  | 'invalid-messages'
  | 'invalid-model'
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

async function parseChatRequest(c: Context): Promise<ChatRequest> {
  let body: unknown
  try {
    body = await c.req.json()
  } catch {
    throw new ApiError(400, 'invalid-messages', 'Body must be JSON: { "messages": UIMessage[] }.')
  }
  const { messages, id, model } = (body as { messages?: unknown; id?: unknown; model?: unknown } | null) ?? {}
  if (!Array.isArray(messages)) {
    throw new ApiError(400, 'invalid-messages', 'Body must contain "messages" as an array of UIMessage.')
  }
  if (model !== undefined && (typeof model !== 'string' || !modelPattern.test(model))) {
    throw new ApiError(400, 'invalid-model', `"model" must be a model id like "claude-sonnet-4.5", got ${JSON.stringify(model)}.`)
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
  const result = await safeValidateUIMessages({ messages })
  if (!result.success) {
    const detail = result.error.message.split('\n')[0]
    throw new ApiError(400, 'invalid-messages', `messages are not valid UIMessage[]: ${detail}`)
  }
  const chatId = typeof id === 'string' && runIdPattern.test(id) ? id : undefined
  return { chatId, messages: result.data, model }
}

export type ChatAppOptions = {
  provider: SandboxProvider
  store: RunStore
  /** Interval of the `: ping` SSE comment that keeps idle proxies and Bun from closing a quiet stream. */
  heartbeatMs?: number
}

export function createChatApp({ provider, store, heartbeatMs = 15_000 }: ChatAppOptions) {
  const app = new Hono()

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

  app.notFound((c) => c.json({ error: { code: 'not-found', message: `No route for ${c.req.method} ${c.req.path}.` } }, 404))

  app.onError((error, c) => {
    if (error instanceof ApiError) return c.json({ error: { code: error.code, message: error.message } }, error.status)
    console.error(error)
    return c.json({ error: { code: 'internal', message: 'Internal server error.' } }, 500)
  })

  return app
}
