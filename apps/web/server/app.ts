import { safeValidateUIMessages, UI_MESSAGE_STREAM_HEADERS, type UIMessage } from 'ai'
import { Hono, type Context } from 'hono'
import { streamSSE } from 'hono/streaming'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import {
  AttachmentTooLargeError,
  MAX_ATTACHMENT_BYTES,
  UnknownAttachmentSessionError,
  type AttachmentStore,
} from './attachments/attachment-store'
import { initialPiMapState, mapPiEvent } from './chat/map-pi-event'
import type { RunStore } from './chat/run-store'
import { type SandboxProvider, SandboxRunError } from './chat/types'
import type { AuthService } from './auth/auth'
import { type AuthEnv, clearCookies, clientIp, currentSession, issueCookies, requireOwner } from './auth/http'
import { InvalidFileQueryError, listFiles } from './files/list-files'
import { healthOf } from './health'
import { LayerError } from './layer/layer'
import type { LocalSettings, ServerConfig } from './local/provider'
import { AgentFileError } from './pi/agent-dir'
import { LayerRequestError } from './pi/session-provider'
import type { OwnerSessions, SessionStore } from './sessions/session-store'
import { SettingsInputError } from './settings/input'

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
  | 'invalid-title'
  | 'invalid-text'
  | 'invalid-attachment'
  | 'attachment-too-large'
  | 'attachment-not-found'
  | 'approval-not-found'
  | 'invalid-answer'
  | 'invalid-settings'
  | 'invalid-settings-file'
  | 'invalid-credentials'
  | 'invalid-setup'
  | 'setup-complete'
  | 'rate-limited'
  | 'credentials-in-url'
  | 'unavailable'
  | 'not-found'
  | 'invalid-changes'
  | 'no-layer'
  | 'chat-running'
  | 'unknown-change'
  | 'apply-failed'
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
const maxTitleLength = 200
/** Room for the multipart boundary and headers around a file at the size limit. */
const multipartOverhead = 64 * 1024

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

function cursorFrom(c: Context<AuthEnv>): Cursor | undefined {
  const raw = c.req.header('last-event-id') ?? c.req.query('lastEventId') ?? c.req.query('cursor')
  return raw === undefined ? undefined : parseCursor(raw)
}

type ChatRequest = { chatId: string | undefined; messages: UIMessage[]; model: string | undefined }

/** `{ paths?, overwrite? }` of an apply or a discard; `paths` names changes as `GET /api/sessions/:id/changes` lists them. */
async function changeRequest(c: Context<AuthEnv>, allowed: readonly ('paths' | 'overwrite')[]): Promise<{ paths?: string[]; overwrite: boolean }> {
  const shape = `{ "paths"?: string[]${allowed.includes('overwrite') ? ', "overwrite"?: boolean' : ''} }`
  const body = await readJson(c, 'invalid-changes', shape)
  const extra = Object.keys(body).filter((key) => !(allowed as readonly string[]).includes(key))
  if (extra.length > 0) throw new ApiError(400, 'invalid-changes', `Unknown field ${extra.join(', ')}; the body is ${shape}.`)
  const { paths, overwrite } = body
  if (paths !== undefined && !(Array.isArray(paths) && paths.length <= 10_000 && paths.every((path) => typeof path === 'string' && path !== '' && path.length <= 4096 && !path.includes('\0')))) {
    throw new ApiError(400, 'invalid-changes', '"paths" must be an array of the paths the changes list names.')
  }
  if (overwrite !== undefined && typeof overwrite !== 'boolean') throw new ApiError(400, 'invalid-changes', '"overwrite" must be true or false.')
  return { ...(paths !== undefined && { paths: paths as string[] }), overwrite: overwrite === true }
}

async function readJson(c: Context<AuthEnv>, code: ErrorCode, shape: string): Promise<Record<string, unknown>> {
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

async function parseChatRequest(c: Context<AuthEnv>): Promise<ChatRequest> {
  const { messages, id, model } = await readJson(c, 'invalid-messages', '{ "messages": UIMessage[] }')
  if (!Array.isArray(messages)) {
    throw new ApiError(400, 'invalid-messages', 'Body must contain "messages" as an array of UIMessage.')
  }
  if (model !== undefined) assertModel(model)
  const chatId = typeof id === 'string' && runIdPattern.test(id) ? id : undefined
  return { chatId, messages: await validateMessages(messages), model }
}

type SessionBody = { messages: UIMessage[]; draft: string; model: string }

async function parseSessionBody(c: Context<AuthEnv>): Promise<SessionBody> {
  const { messages, draft, model } = await readJson(c, 'invalid-messages', '{ "messages": UIMessage[], "draft": string, "model": string }')
  if (typeof draft !== 'string' || draft.length > maxDraftLength) {
    throw new ApiError(400, 'invalid-draft', `"draft" must be a string of at most ${maxDraftLength} characters.`)
  }
  assertModel(model)
  return { messages: await validateMessages(messages, { allowEmpty: true }), draft, model }
}

function sessionIdFrom(c: Context<AuthEnv>): string {
  const id = c.req.param('id') ?? ''
  if (!sessionIdPattern.test(id)) {
    throw new ApiError(400, 'invalid-session-id', `Session id ${JSON.stringify(id)} must match ${sessionIdPattern.source}.`)
  }
  return id
}

const sessionNotFound = (id: string) => new ApiError(404, 'session-not-found', `No session ${id}.`)

export type ChatAppOptions = {
  /** The owner account: every route but health, auth state, login and setup requires its session. */
  auth: AuthService
  provider: SandboxProvider
  store: RunStore
  /** Interval of the `: ping` SSE comment that keeps idle proxies and Bun from closing a quiet stream. */
  heartbeatMs?: number
  sessions?: SessionStore
  /** Directory `/api/files` lists, read-only. */
  filesRoot?: string
  attachments?: AttachmentStore
  /** What `GET /api/health` decides from, and `GET /api/config` answers. */
  config?: ServerConfig
  /** Behind `/api/settings`; refreshes `config` when Pi's files change. */
  settings?: LocalSettings
}

type LiveRun = { stopping: Promise<boolean> | undefined; stopped: AbortController; done: Promise<void> }

const attachmentUrl = (sessionId: string, attachmentId: string) =>
  `/api/sessions/${encodeURIComponent(sessionId)}/attachments/${encodeURIComponent(attachmentId)}`

const tooLarge = (size: number) =>
  new ApiError(
    413,
    'attachment-too-large',
    `The file is ${(size / (1024 * 1024)).toFixed(1)} MB; the maximum is ${MAX_ATTACHMENT_BYTES / (1024 * 1024)} MB.`,
  )

function contentDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_')
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`
}

/** Credentials travel in the JSON body only; a query string on a credential route is refused before it is read. */
function assertNoQuery(c: Context<AuthEnv>): void {
  if (new URL(c.req.url).search !== '') throw new ApiError(400, 'credentials-in-url', 'Send credentials in the JSON body; this route takes no query string.')
}

const userOf = (c: Context<AuthEnv>) => c.get('user').id

export function createChatApp({ auth, provider, store, heartbeatMs = 15_000, sessions, filesRoot, attachments, config, settings }: ChatAppOptions) {
  const app = new Hono<AuthEnv>()
  const live = new Map<string, LiveRun>()

  app.use('*', requireOwner(auth))

  app.get('/api/health', (c) => {
    const ok = config === undefined || healthOf(config).healthy
    return c.json({ ok }, ok ? 200 : 503)
  })

  app.get('/api/auth/state', (c) => c.json({ setupRequired: auth.setupRequired() }))

  const tooMany = () => new ApiError(429, 'rate-limited', 'Too many attempts. Try again later.')

  app.post('/api/auth/setup', async (c) => {
    assertNoQuery(c)
    const { token, email, password } = await readJson(c, 'invalid-setup', '{ "token": string, "email": string, "password": string }')
    const result = await auth.setup({ token, email, password, ip: clientIp(c) })
    if (!result.ok) {
      if (result.reason === 'limited') throw tooMany()
      if (result.reason === 'complete') throw new ApiError(409, 'setup-complete', 'This server already has its account. Sign in instead.')
      if (result.reason === 'invalid-email') throw new ApiError(400, 'invalid-setup', 'Enter an email address.')
      if (result.reason === 'weak-password') throw new ApiError(400, 'invalid-setup', 'Use a password of at least 8 characters.')
      throw new ApiError(401, 'invalid-setup', 'The setup token is not valid.')
    }
    issueCookies(c, result.session)
    return c.json({ user: { email: result.session.user.email } }, 201)
  })

  app.post('/api/auth/login', async (c) => {
    assertNoQuery(c)
    const { email, password } = await readJson(c, 'invalid-credentials', '{ "email": string, "password": string }')
    const previous = currentSession(c)
    const result = await auth.login({ email, password, ip: clientIp(c), ...(previous !== undefined && { previous }) })
    if (!result.ok) {
      if (result.reason === 'limited') throw tooMany()
      throw new ApiError(401, 'invalid-credentials', 'The email or password is incorrect.')
    }
    issueCookies(c, result.session)
    return c.json({ user: { email: result.session.user.email } })
  })

  app.post('/api/auth/logout', (c) => {
    const session = currentSession(c)
    if (session !== undefined) auth.logout(session)
    clearCookies(c)
    return c.json({ ok: true })
  })

  app.get('/api/auth/me', (c) => c.json({ user: { email: c.get('user').email } }))

  const sessionStore = (c: Context<AuthEnv>): OwnerSessions => {
    if (!sessions) throw new ApiError(503, 'unavailable', 'Sessions are not configured on this server.')
    return sessions.forOwner(userOf(c))
  }

  const attachmentStore = (): AttachmentStore => {
    if (!attachments) throw new ApiError(503, 'unavailable', 'Attachments are not configured on this server.')
    return attachments
  }

  function startRun({ chatId, messages, model }: ChatRequest, userId: string): string {
    const runId = crypto.randomUUID()
    store.create(runId, userId)
    const stopped = new AbortController()
    const whenStopped = new Promise<'stopped'>((resolve) => stopped.signal.addEventListener('abort', () => resolve('stopped'), { once: true }))
    const done = (async () => {
      let state = initialPiMapState(runId)
      let finished = false
      try {
        const events = provider.run({ runId, chatId, userId, messages, ...(model === undefined ? {} : { model }) })[Symbol.asyncIterator]()
        for (;;) {
          const next = await Promise.race([events.next(), whenStopped])
          if (next === 'stopped') {
            void events.return?.(undefined)?.catch(() => {})
            break
          }
          if (next.done) break
          const result = mapPiEvent(state, next.value)
          state = result.state
          for (const chunk of result.chunks) {
            store.append(runId, chunk)
            if (chunk.type === 'finish') finished = true
          }
        }
      } catch (error) {
        if (!live.get(runId)?.stopping) {
          if (error instanceof SandboxRunError) console.error(`chat run ${runId} failed: ${error.message}`)
          else console.error(`chat run ${runId} failed`, error)
          store.append(runId, { type: 'error', errorText: error instanceof SandboxRunError ? error.message : 'The sandbox run failed.' })
        }
      } finally {
        if (live.get(runId)?.stopping && !finished) store.append(runId, { type: 'finish', finishReason: 'interrupted' })
        live.delete(runId)
        store.finish(runId)
      }
    })()
    live.set(runId, { stopping: undefined, stopped, done })
    return runId
  }

  /** Stops a live run: the provider ends what it started, then the run's stream is finished. False if the run is not live. */
  function stopRun(runId: string): Promise<boolean> {
    const run = live.get(runId)
    if (!run) return Promise.resolve(false)
    run.stopping ??= (async () => {
      try {
        await provider.stop?.(runId)
      } catch (error) {
        console.error(`stopping chat run ${runId} failed`, error)
      }
      run.stopped.abort()
      await run.done
      return true
    })()
    return run.stopping
  }

  const runNotFound = (runId: string) => new ApiError(404, 'run-not-found', `No run ${runId}.`)

  function resolveCursor(cursor: Cursor, userId: string): Cursor {
    if (!store.ownedBy(cursor.runId, userId)) throw runNotFound(cursor.runId)
    const lastSeq = store.lastSeq(cursor.runId)
    if (cursor.seq > lastSeq) {
      throw new ApiError(409, 'cursor-out-of-range', `Cursor seq ${cursor.seq} is past the last seq ${lastSeq} of run ${cursor.runId}.`)
    }
    return cursor
  }

  /** `stopOnAbort`: the client dropping this stream stops the run, as `useChat().stop()` does by aborting its fetch. */
  function stream(c: Context<AuthEnv>, { runId, seq }: Cursor, { stopOnAbort = false } = {}) {
    for (const [name, value] of Object.entries(UI_MESSAGE_STREAM_HEADERS)) c.header(name, value)
    const response = streamSSE(c, async (sse) => {
      const abort = new AbortController()
      sse.onAbort(() => {
        abort.abort()
        if (stopOnAbort) void stopRun(runId)
      })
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
    // After streamSSE, which sets its own `no-cache`: proxies and CDNs must neither compress nor buffer the stream.
    response.headers.set('cache-control', 'no-cache, no-transform')
    response.headers.set('x-accel-buffering', 'no')
    return response
  }

  app.post('/api/chat', async (c) => {
    const cursor = cursorFrom(c)
    if (cursor) return stream(c, resolveCursor(cursor, userOf(c)))
    const request = await parseChatRequest(c)
    const workspace = workspaceOf(c, request.chatId)
    const runId = startRun(request, userOf(c))
    c.header('x-run-id', runId)
    if (workspace !== undefined) c.header('x-workspace', workspace)
    // A provider that can stop runs owns processes; a dropped first stream is the page's stop, so nothing keeps running unseen.
    return stream(c, { runId, seq: 0 }, { stopOnAbort: provider.stop !== undefined })
  })

  /** A provider with a workspace per session needs the request's `id` to be an existing chat session. */
  function workspaceOf(c: Context<AuthEnv>, chatId: string | undefined): string | undefined {
    if (!provider.workspaceOf) return undefined
    if (chatId === undefined) throw new ApiError(400, 'invalid-session-id', 'Body must name the chat session as "id"; this provider runs each session in its own workspace.')
    let workspace: string | undefined
    try {
      workspace = provider.workspaceOf(chatId, userOf(c))
    } catch (error) {
      throw new ApiError(400, 'invalid-session-id', error instanceof Error ? error.message : String(error))
    }
    if (sessions && !sessions.forOwner(userOf(c)).get(chatId)) throw sessionNotFound(chatId)
    return workspace
  }

  app.post('/api/chat/:runId/stop', async (c) => {
    const runId = c.req.param('runId')
    if (!runIdPattern.test(runId)) throw new ApiError(400, 'invalid-cursor', `Run ${JSON.stringify(runId)} must match ${runIdPattern.source}.`)
    if (!store.ownedBy(runId, userOf(c))) throw runNotFound(runId)
    return c.json({ ok: true, stopped: await stopRun(runId) })
  })

  app.get('/api/config', async (c) => {
    if (!config) throw new ApiError(503, 'unavailable', 'This server reports no configuration.')
    return c.json(settings ? await settings.config() : config)
  })

  const settingsOf = (): LocalSettings => {
    if (!settings) throw new ApiError(503, 'unavailable', 'Settings are not configured on this server.')
    return settings
  }

  /** Settings errors are the user's to fix: bad input, or a file of Pi's the server will not rewrite. Neither quotes a key. */
  const settingsChange = async (change: Promise<unknown>) => {
    try {
      return await change
    } catch (error) {
      if (error instanceof SettingsInputError) throw new ApiError(400, 'invalid-settings', error.message)
      if (error instanceof AgentFileError) throw new ApiError(409, 'invalid-settings-file', error.message)
      throw error
    }
  }

  app.get('/api/settings', async (c) => c.json(await settingsOf().view()))

  app.put('/api/settings/providers/:id', async (c) => {
    assertNoQuery(c)
    const control = settingsOf()
    const body = await readJson(c, 'invalid-settings', '{ "apiKey": string }')
    return c.json(await settingsChange(control.setKey(c.req.param('id'), body)))
  })

  app.delete('/api/settings/providers/:id', async (c) => {
    assertNoQuery(c)
    return c.json(await settingsChange(settingsOf().removeProvider(c.req.param('id'))))
  })

  app.put('/api/settings/model', async (c) => {
    const control = settingsOf()
    const body = await readJson(c, 'invalid-settings', '{ "provider": string, "model": string }')
    return c.json(await settingsChange(control.setModel(body)))
  })

  const resume = (c: Context<AuthEnv>, runId: string) => {
    const cursor = cursorFrom(c) ?? { runId, seq: 0 }
    if (cursor.runId !== runId) {
      throw new ApiError(400, 'invalid-cursor', `Cursor run ${cursor.runId} does not match path run ${runId}.`)
    }
    return stream(c, resolveCursor(cursor, userOf(c)))
  }

  app.post('/api/chat/:runId/approvals/:requestId', async (c) => {
    const runId = c.req.param('runId')
    const requestId = c.req.param('requestId')
    if (!runIdPattern.test(runId) || !runIdPattern.test(requestId)) {
      throw new ApiError(400, 'invalid-cursor', `Run ${JSON.stringify(runId)} and request ${JSON.stringify(requestId)} must match ${runIdPattern.source}.`)
    }
    const { confirmed } = await readJson(c, 'invalid-answer', '{ "confirmed": boolean }')
    if (typeof confirmed !== 'boolean') throw new ApiError(400, 'invalid-answer', 'Body must be { "confirmed": boolean }.')
    if (!provider.respond) throw new ApiError(503, 'unavailable', 'This sandbox provider asks for no approvals.')
    if (!store.ownedBy(runId, userOf(c)) || !(await provider.respond({ runId, requestId, confirmed }))) {
      throw new ApiError(404, 'approval-not-found', `Run ${runId} has no open approval ${requestId}; it was answered already or the run ended.`)
    }
    return c.json({ ok: true })
  })

  app.get('/api/chat/:runId', (c) => resume(c, c.req.param('runId')))
  // The AI SDK's default reconnect URL is `${api}/${chatId}/stream`.
  app.get('/api/chat/:runId/stream', (c) => resume(c, c.req.param('runId')))

  app.get('/api/sessions', (c) => c.json({ sessions: sessionStore(c).list() }))

  app.post('/api/sessions', async (c) => {
    const store = sessionStore(c)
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
    const state = sessionStore(c).get(id)
    if (!state) throw sessionNotFound(id)
    return c.json(state)
  })

  app.put('/api/sessions/:id', async (c) => {
    const store = sessionStore(c)
    const id = sessionIdFrom(c)
    const body = await parseSessionBody(c)
    if (!store.get(id)) throw sessionNotFound(id)
    return c.json(store.save(id, body))
  })

  app.patch('/api/sessions/:id', async (c) => {
    const store = sessionStore(c)
    const id = sessionIdFrom(c)
    const { title } = await readJson(c, 'invalid-title', '{ "title": string }')
    if (typeof title !== 'string' || title.length > maxTitleLength) {
      throw new ApiError(400, 'invalid-title', `"title" must be a string of at most ${maxTitleLength} characters; send "" to use the automatic title.`)
    }
    const session = store.rename(id, title)
    if (!session) throw sessionNotFound(id)
    return c.json({ session })
  })

  app.post('/api/sessions/:id/auto-title', async (c) => {
    const store = sessionStore(c)
    const id = sessionIdFrom(c)
    const { text } = await readJson(c, 'invalid-text', '{ "text": string }')
    if (typeof text !== 'string' || text.length > maxDraftLength) {
      throw new ApiError(400, 'invalid-text', `"text" must be a string of at most ${maxDraftLength} characters.`)
    }
    const session = store.autoTitle(id, text)
    if (!session) throw sessionNotFound(id)
    return c.json({ session })
  })

  app.delete('/api/sessions/:id', (c) => {
    const id = sessionIdFrom(c)
    if (!sessionStore(c).delete(id)) throw sessionNotFound(id)
    try {
      attachments?.removeSession(id)
    } catch (error) {
      console.error(`Removing attachments of deleted session ${id} failed`, error)
    }
    return c.json({ ok: true })
  })

  app.post('/api/sessions/:id/attachments', async (c) => {
    const files = attachmentStore()
    const id = sessionIdFrom(c)
    if (!sessionStore(c).get(id)) throw sessionNotFound(id)
    const declared = Number(c.req.header('content-length') ?? 0)
    if (declared > MAX_ATTACHMENT_BYTES + multipartOverhead) throw tooLarge(declared - multipartOverhead)
    let file: unknown
    try {
      file = (await c.req.parseBody())['file']
    } catch {
      throw new ApiError(400, 'invalid-attachment', 'Body must be multipart/form-data with a "file" field.')
    }
    if (!(file instanceof File)) throw new ApiError(400, 'invalid-attachment', 'Body must be multipart/form-data with a "file" field.')
    if (file.size > MAX_ATTACHMENT_BYTES) throw tooLarge(file.size)
    try {
      const saved = files.save({
        sessionId: id,
        filename: file.name,
        mediaType: file.type,
        size: file.size,
        data: new Uint8Array(await file.arrayBuffer()),
      })
      const { id: attachmentId, filename, mediaType, size } = saved
      return c.json({ attachment: { id: attachmentId, filename, mediaType, size, url: attachmentUrl(id, attachmentId) } }, 201)
    } catch (error) {
      if (error instanceof AttachmentTooLargeError) throw tooLarge(error.size)
      if (error instanceof UnknownAttachmentSessionError) throw sessionNotFound(id)
      throw error
    }
  })

  app.get('/api/sessions/:id/attachments/:attachmentId', (c) => {
    const files = attachmentStore()
    const id = sessionIdFrom(c)
    const attachmentId = c.req.param('attachmentId')
    if (!sessionStore(c).get(id)) throw new ApiError(404, 'attachment-not-found', `No attachment ${attachmentId} in session ${id}.`)
    const stored = files.get(id, attachmentId)
    if (!stored) throw new ApiError(404, 'attachment-not-found', `No attachment ${attachmentId} in session ${id}.`)
    return new Response(Bun.file(stored.path), {
      headers: {
        'content-type': stored.mediaType,
        'content-disposition': contentDisposition(stored.filename),
        'x-content-type-options': 'nosniff',
        'content-security-policy': "sandbox; default-src 'none'",
        'cache-control': 'private, max-age=31536000, immutable',
      },
    })
  })

  /**
   * A chat session's changes against the main folder (ADR 0010), after `change` if there is one: the provider runs the session
   * on a layer over the main folder. A conflict answers 409 with the conflicting changes; nothing was applied.
   */
  const layerChanges = async (c: Context<AuthEnv>, change?: (id: string, userId: string) => Promise<unknown>) => {
    const id = sessionIdFrom(c)
    if (sessions && !sessionStore(c).get(id)) throw sessionNotFound(id)
    const { changes } = provider
    if (!changes) {
      if (change) throw new ApiError(503, 'unavailable', 'This server runs no chat on a layer over the main folder.')
      return c.json({ changes: [] })
    }
    try {
      if (change) await change(id, userOf(c))
      return c.json({ changes: await changes(id, userOf(c)) })
    } catch (error) {
      if (error instanceof LayerRequestError) throw new ApiError(error.status, error.code, error.message)
      if (error instanceof LayerError && error.code === 'layer_conflict') return c.json({ error: { code: 'layer-conflict', message: error.message, conflicts: error.conflicts } }, 409)
      if (error instanceof LayerError) throw new ApiError(error.code === 'layer_unknown_path' ? 400 : 409, error.code === 'layer_unknown_path' ? 'unknown-change' : 'apply-failed', error.message)
      throw error
    }
  }

  app.get('/api/sessions/:id/changes', (c) => layerChanges(c))

  app.post('/api/sessions/:id/changes/apply', async (c) => {
    const { paths, overwrite } = await changeRequest(c, ['paths', 'overwrite'])
    return layerChanges(c, (id, userId) => provider.apply!(id, userId, { ...(paths && { paths }), overwrite }))
  })

  app.post('/api/sessions/:id/changes/discard', async (c) => {
    const { paths } = await changeRequest(c, ['paths'])
    return layerChanges(c, (id, userId) => provider.discard!(id, userId, { ...(paths && { paths }) }))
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
