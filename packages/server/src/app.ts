import { memoryPageHeader, paths } from '@bangent/protocol'
import type {
  DiagnosticsAgentCode,
  DiagnosticsAgentStatus,
  DiagnosticsModelCode,
  DiagnosticsModelStatus,
  DiagnosticsReport,
  DiagnosticsSandboxCode,
  DiagnosticsSandboxMode,
  DiagnosticsSandboxStatus,
} from '@bangent/protocol'
import { Hono } from 'hono'
import type { Handler, MiddlewareHandler } from 'hono'
import { compress } from 'hono/compress'
import { ApiError, assertNoQuery, finishRoutes, readJson } from '@bangent/internal/http'
import type { PlatformAccess } from '@bangent/internal/platform-access'
import type { AuthService } from './auth/auth'
import { clientIp, currentSession, issueCookies, loginChanged, requireOwner } from './auth/http';
import type { AuthEnv } from './auth/http';

const DEFAULT_DIAGNOSTICS_TIMEOUT_MS = 5000

const agentStatuses: ReadonlyArray<DiagnosticsAgentStatus> = ['ok', 'needs-setup', 'unreachable', 'unknown']
const agentCodes: ReadonlyArray<DiagnosticsAgentCode> = ['ready', 'needs-setup', 'pi-unavailable', 'agent-unreachable', 'timeout']
const sandboxStatuses: ReadonlyArray<DiagnosticsSandboxStatus> = ['ok', 'unreachable', 'unknown']
const sandboxModes: ReadonlyArray<DiagnosticsSandboxMode> = ['remote', 'local', 'unknown']
const sandboxCodes: ReadonlyArray<DiagnosticsSandboxCode> = ['remote', 'local', 'sandbox-unreachable', 'agent-unreachable', 'timeout']
const modelStatuses: ReadonlyArray<DiagnosticsModelStatus> = ['ready', 'needs-setup', 'unavailable', 'unknown']
const modelCodes: ReadonlyArray<DiagnosticsModelCode> = ['ready', 'needs-setup', 'pi-unavailable', 'agent-unreachable']

type RawDiagnosticsSection = {
  status?: unknown
  mode?: unknown
  latencyMs?: unknown
  code?: unknown
  provider?: unknown
  model?: unknown
}

type RawDiagnosticsPayload = {
  agent?: RawDiagnosticsSection
  sandbox?: RawDiagnosticsSection
  model?: RawDiagnosticsSection
}

const isRawPayload = (value: unknown): value is RawDiagnosticsPayload =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isRawSection = (value: unknown): value is RawDiagnosticsSection =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function pickEnum<T extends string>(allowed: ReadonlyArray<T>, value: unknown, fallback: T): T {
  for (const candidate of allowed) {
    if (candidate === value) {return candidate}
  }
  return fallback
}

const safeLatency = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : 0

const safeIdentifier = (value: unknown): string | null => {
  if (typeof value !== 'string') {return null}
  const trimmed = value.trim()
  if (trimmed === '' || trimmed.length > 160) {return null}
  if (trimmed.startsWith('/') || trimmed.startsWith('\\') || trimmed.includes('://') || /[\s\0]/.test(trimmed)) {return null}
  return trimmed
}

function degradedDiagnostics(startedAt: number, agentLatencyMs: number, timedOut: boolean): DiagnosticsReport {
  const code = timedOut ? 'timeout' : 'agent-unreachable'
  return {
    checkedAt: Date.now(),
    server: { status: 'ok', latencyMs: Math.max(0, Math.round(performance.now() - startedAt)), code: 'ready' },
    agent: { status: 'unreachable', latencyMs: agentLatencyMs, code },
    sandbox: { status: 'unknown', mode: 'unknown', latencyMs: 0, code },
    model: { status: 'unknown', provider: null, model: null, code: 'agent-unreachable' },
  }
}

function sanitizeAgentDiagnostics(raw: unknown, startedAt: number, agentLatencyMs: number): DiagnosticsReport {
  if (!isRawPayload(raw) || !isRawSection(raw.agent) || !isRawSection(raw.sandbox) || !isRawSection(raw.model)) {
    return degradedDiagnostics(startedAt, agentLatencyMs, false)
  }
  const modelStatus = pickEnum(modelStatuses, raw.model.status, 'unknown')
  const provider = modelStatus === 'ready' ? safeIdentifier(raw.model.provider) : null
  const model = modelStatus === 'ready' ? safeIdentifier(raw.model.model) : null
  return {
    checkedAt: Date.now(),
    server: { status: 'ok', latencyMs: Math.max(0, Math.round(performance.now() - startedAt)), code: 'ready' },
    agent: {
      status: pickEnum(agentStatuses, raw.agent.status, 'unknown'),
      latencyMs: agentLatencyMs,
      code: pickEnum(agentCodes, raw.agent.code, 'agent-unreachable'),
    },
    sandbox: {
      status: pickEnum(sandboxStatuses, raw.sandbox.status, 'unknown'),
      mode: pickEnum(sandboxModes, raw.sandbox.mode, 'unknown'),
      latencyMs: safeLatency(raw.sandbox.latencyMs),
      code: pickEnum(sandboxCodes, raw.sandbox.code, 'agent-unreachable'),
    },
    model: {
      status: modelStatus,
      provider,
      model,
      code: pickEnum(modelCodes, raw.model.code, 'agent-unreachable'),
    },
  }
}

const cancelStream = (response: Response | undefined) => {
  if (!response?.body || response.body.locked) {return}
  void response.body.cancel().catch(() => {})
}

async function fetchDiagnosticsPayload(
  agent: ChatAppOptions['agent'],
  url: string,
  owner: string,
  timeoutMs: number,
  requestSignal: AbortSignal,
): Promise<{ ok: true; body: unknown } | { ok: false; timedOut: boolean }> {
  if (requestSignal.aborted) {
    return { ok: false, timedOut: false }
  }
  const controller = new AbortController()
  let timedOut = false
  let finished = false
  let activeReader: ReadableStreamDefaultReader<Uint8Array> | undefined
  let activeResponse: Response | undefined

  const cancelActive = () => {
    if (activeReader) {
      const reader = activeReader
      activeReader = undefined
      void reader.cancel().catch(() => {})
      return
    }
    cancelStream(activeResponse)
  }

  let rejectBudget: ((reason: Error) => void) | undefined
  const budgetPromise = new Promise<never>((_resolve, reject) => {
    rejectBudget = reject
  })

  const onAbort = () => {
    finished = true
    controller.abort()
    cancelActive()
    rejectBudget?.(new Error('aborted'))
  }

  const timer = setTimeout(() => {
    timedOut = true
    finished = true
    controller.abort()
    cancelActive()
    rejectBudget?.(new Error('timeout'))
  }, timeoutMs)

  requestSignal.addEventListener('abort', onAbort, { once: true })

  const run = async (): Promise<{ ok: true; body: unknown } | { ok: false; timedOut: boolean }> => {
    const probeRequest = new Request(url, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: controller.signal,
    })
    const response = await agent(probeRequest, owner)
    if (finished || timedOut || controller.signal.aborted) {
      cancelStream(response)
      return { ok: false, timedOut }
    }
    activeResponse = response
    if (!response.ok) {
      cancelStream(response)
      return { ok: false, timedOut: false }
    }
    if (!response.body) {
      return { ok: true, body: null }
    }
    const reader = response.body.getReader()
    activeReader = reader
    const decoder = new TextDecoder()
    let text = ''
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (finished || timedOut || controller.signal.aborted) {
          return { ok: false, timedOut }
        }
        if (done) {break}
        text += decoder.decode(value, { stream: true })
      }
      text += decoder.decode()
    } finally {
      if (activeReader === reader) {activeReader = undefined}
      try {
        reader.releaseLock()
      } catch {
        // Stream may already be cancelled or closed.
      }
    }
    if (finished || timedOut || controller.signal.aborted) {
      return { ok: false, timedOut }
    }
    try {
      const body: unknown = JSON.parse(text)
      return { ok: true, body }
    } catch {
      return { ok: true, body: null }
    }
  }

  const work = run()
  void work.catch(() => {})
  void budgetPromise.catch(() => {})

  try {
    return await Promise.race([work, budgetPromise])
  } catch {
    return { ok: false, timedOut }
  } finally {
    finished = true
    clearTimeout(timer)
    requestSignal.removeEventListener('abort', onAbort)
  }
}

export type ChatAppOptions = {
  auth: AuthService
  access: PlatformAccess
  agent: (request: Request, owner?: string, memoryPage?: string) => Promise<Response>
  diagnosticsTimeoutMs?: number
}

// Bind the page's ephemeral nonce to this login without forwarding either browser credential.
function memoryPage(request: Request, login?: string) {
  const page = request.headers.get(memoryPageHeader)
  if (!login || !page || page.length > 64 || request.headers.has('authorization')) {return}
  return new Bun.CryptoHasher('sha256', login).update(`memory-page:${page}`).digest('base64url')
}

const privateControls: MiddlewareHandler<AuthEnv> = async (c, next) => {
  await next()
  c.header('cache-control', 'private, no-store')
}

export function createChatApp({ auth, access, agent, diagnosticsTimeoutMs = DEFAULT_DIAGNOSTICS_TIMEOUT_MS }: ChatAppOptions) {
  const app = new Hono<AuthEnv>()
  // A transcript snapshot leaves here compressed; the session stream carries `no-transform` and passes through untouched.
  app.use(compress())
  app.get('/api/shared/sessions/:id', (c) => agent(c.req.raw))
  app.use('/api/sessions/:id/original-reply', async (c, next) => {
    await next()
    if (!c.res.headers.get('cache-control')?.includes('no-store')) {c.header('cache-control', 'private, no-store')}
  })
  app.use(paths.workbench, privateControls)
  app.use('/api/sessions/:id/follow-ups', privateControls)
  app.use('*', requireOwner(auth, access))
  app.get(paths.health, (c) => c.json({ ok: true }))

  app.get(paths.authState, (c) => c.json({ setupRequired: auth.setupRequired() }))

  app.post(paths.setup, async (c) => {
    assertNoQuery(c)
    const { email, password } = await readJson(c, '{ "email": string, "password": string }', 'invalid-setup')
    const result = await auth.setup({ email, password })
    if (!result.ok) {
      if (result.reason === 'complete') {throw new ApiError(409, 'setup-complete', 'This server already has its account. Sign in instead.')}
      if (result.reason === 'invalid-email') {throw new ApiError(400, 'invalid-setup', 'Enter an email address.')}
      throw new ApiError(400, 'invalid-setup', 'Use a password of at least 8 characters.')
    }
    issueCookies(c, result.session)
    return c.json({ user: { email: result.session.user.email } }, 201)
  })

  app.post(paths.login, async (c) => {
    assertNoQuery(c)
    const { email, password } = await readJson(c, '{ "email": string, "password": string }', 'invalid-credentials')
    const previous = currentSession(c)
    const result = await auth.login({ email, password, ip: clientIp(c), ...(previous !== undefined && { previous }) })
    if (!result.ok) {
      if (result.reason === 'changed') {return loginChanged(c)}
      if (result.reason === 'limited') {throw new ApiError(429, 'rate-limited', 'Too many attempts. Try again later.')}
      throw new ApiError(401, 'invalid-credentials', 'The email or password is incorrect.')
    }
    issueCookies(c, result.session)
    return c.json({ user: { email: result.session.user.email } })
  })

  // A late response must not expire another login's cookies. Revoke only the request's session.
  app.post(paths.logout, (c) => {
    const session = currentSession(c)
    if (session !== undefined) {auth.logout(session)}
    return c.json({ ok: true })
  })
  app.post(paths.revokeLogin, (c) => {
    assertNoQuery(c)
    const session = currentSession(c)
    if (!session || c.req.header('authorization')) {return c.body(null, 403)}
    auth.logout(session)
    return c.json({ revoked: true })
  })

  app.get(paths.me, (c) => c.json({ user: { email: c.get('user').email } }))

  app.get(paths.settingsDiagnostics, async (c) => {
    c.header('cache-control', 'no-store')
    const startedAt = performance.now()
    const agentStartedAt = performance.now()
    const result = await fetchDiagnosticsPayload(agent, c.req.url, c.get('user').id, diagnosticsTimeoutMs, c.req.raw.signal)
    const agentLatencyMs = Math.max(0, Math.round(performance.now() - agentStartedAt))
    if (!result.ok) {
      return c.json(degradedDiagnostics(startedAt, agentLatencyMs, result.timedOut))
    }
    return c.json(sanitizeAgentDiagnostics(result.body, startedAt, agentLatencyMs))
  })

  const controls: Handler<AuthEnv> = async c => {
    const login = currentSession(c)
    if (!login) {return c.body(null, 403)}
    const owner = c.get('user').id
    const current = () => auth.authenticate(login)?.user.id === owner && auth.ownerId() === owner
    let request = c.req.raw
    if (request.method === 'POST') {
      const change = await readJson(c, 'Confirm a follow-up action with its current id and version.')
      if (!current()) {return loginChanged(c)}
      request = new Request(request.url, { method: 'POST', body: JSON.stringify(change), signal: request.signal, headers: { 'content-type': 'application/json' } })
    }
    const response = await agent(request, owner)
    if (!response.ok) {return response}
    const body = await response.arrayBuffer()
    if (!current()) {return loginChanged(c)}
    return new Response(body, { headers: response.headers })
  }
  app.get(paths.workbench, controls)
  app.on(['GET', 'POST'], '/api/sessions/:id/follow-ups', controls)

  app.post('/api/sessions/:id/original-reply', async c => {
    const login = currentSession(c)
    if (!login) {return c.body(null, 403)}
    const owner = c.get('user').id
    const response = await agent(c.req.raw, owner)
    if (!response.ok) {return response}
    // A slow read must not outlive the login that requested it.
    const body = await response.arrayBuffer()
    if (auth.authenticate(login)?.user.id !== owner || auth.ownerId() !== owner) {return loginChanged(c)}
    return new Response(body, { headers: response.headers })
  })

  app.on(['GET', 'PATCH'], ['/api/projects/:projectId/memory', '/api/projects/:projectId/default-count'], async c => {
    c.header('cache-control', 'private, no-store')
    const login = currentSession(c)
    if (!login) {throw new ApiError(403, 'not-owner', 'Open project memory from a signed-in page.')}
    const owner = c.get('user').id
    const current = () => auth.authenticate(login)?.user.id === owner && auth.ownerId() === owner
    const body = c.req.method === 'PATCH' ? await readJson(c, 'Confirm a project memory change.') : undefined
    if (!current()) {return loginChanged(c)}
    if (c.req.raw.signal.aborted) {throw new ApiError(409, 'invalid-project', 'Reopen the selected project.')}
    // Bind revisions to this login without sending a credential, browser header or first-prompt proof.
    const binding = new Bun.CryptoHasher('sha256', login).update('project-memory').digest('base64url')
    const response = await agent(new Request(c.req.url, {
      method: c.req.method, signal: c.req.raw.signal,
      ...(body && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    }), owner, binding)
    const bytes = await response.arrayBuffer()
    if (!current()) {return loginChanged(c)}
    return new Response(bytes, { headers: response.headers, status: response.status })
  })

  app.post('/api/sessions/:id/memory-check', async c => {
    const owner = c.get('user').id
    const login = currentSession(c)
    const page = memoryPage(c.req.raw, login)
    c.header('cache-control', 'private, no-store')
    if (!page) {return c.body(null, 409)}
    const proof = await readJson(c, 'Send a memory check or confirmation.')
    const current = () => auth.authenticate(login)?.user.id === owner && auth.ownerId() === owner
    if (!current()) {return c.body(null, 409)}
    const response = await agent(new Request(c.req.url, {
      method: 'POST', body: JSON.stringify(proof), headers: { 'content-type': 'application/json' }, signal: c.req.raw.signal,
    }), owner, page)
    if (!current()) {return c.body(null, 409)}
    return response
  })

  app.post('/api/sessions/:id/prompt', async c => {
    const owner = c.get('user').id
    const login = currentSession(c)
    const response = await agent(c.req.raw, owner, memoryPage(c.req.raw, login))
    if (!response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) {return response}
    // Recheck the original browser login on every private frame, including heartbeats. Observation never extends it.
    const guarded = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        if (c.req.header('authorization') || auth.authenticate(login)?.user.id !== owner || auth.ownerId() !== owner) {
          controller.terminate()
          return
        }
        controller.enqueue(chunk)
      },
    }))
    return new Response(guarded, { headers: response.headers, status: response.status })
  })

  app.all('/api/*', (c) => agent(c.req.raw, c.get('user').id))
  finishRoutes(app)
  return app
}
