import { paths } from '@bangent/protocol'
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
import { compress } from 'hono/compress'
import { ApiError, assertNoQuery, finishRoutes, readJson } from '@bangent/internal/http'
import type { PlatformAccess } from '@bangent/internal/platform-access'
import type { AuthService } from './auth/auth'
import { clearCookies, clientIp, currentSession, issueCookies, requireOwner } from './auth/http';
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

export type ChatAppOptions = {
  auth: AuthService
  access: PlatformAccess
  agent: (request: Request, owner?: string) => Promise<Response>
  diagnosticsTimeoutMs?: number
}

export function createChatApp({ auth, access, agent, diagnosticsTimeoutMs = DEFAULT_DIAGNOSTICS_TIMEOUT_MS }: ChatAppOptions) {
  const app = new Hono<AuthEnv>()
  // A transcript snapshot leaves here compressed; the session stream carries `no-transform` and passes through untouched.
  app.use(compress())
  app.get('/api/shared/sessions/:id', (c) => agent(c.req.raw))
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
      if (result.reason === 'limited') {throw new ApiError(429, 'rate-limited', 'Too many attempts. Try again later.')}
      throw new ApiError(401, 'invalid-credentials', 'The email or password is incorrect.')
    }
    issueCookies(c, result.session)
    return c.json({ user: { email: result.session.user.email } })
  })

  app.post(paths.logout, (c) => {
    const session = currentSession(c)
    if (session !== undefined) {auth.logout(session)}
    clearCookies(c)
    return c.json({ ok: true })
  })

  app.get(paths.me, (c) => c.json({ user: { email: c.get('user').email } }))

  app.get(paths.settingsDiagnostics, async (c) => {
    c.header('cache-control', 'no-store')
    const startedAt = performance.now()
    const agentStartedAt = performance.now()
    const controller = new AbortController()
    let timedOut = false
    const onAbort = () => controller.abort()
    if (c.req.raw.signal.aborted) {controller.abort()}
    else {c.req.raw.signal.addEventListener('abort', onAbort, { once: true })}
    try {
      const response = await new Promise<Response>((resolveResponse, rejectResponse) => {
        const timer = setTimeout(() => {
          timedOut = true
          controller.abort()
          rejectResponse(new Error('timeout'))
        }, diagnosticsTimeoutMs)
        const probeRequest = new Request(c.req.url, {
          method: 'GET',
          headers: { accept: 'application/json' },
          signal: controller.signal,
        })
        agent(probeRequest, c.get('user').id).then(
          (value) => {
            clearTimeout(timer)
            resolveResponse(value)
          },
          (error: unknown) => {
            clearTimeout(timer)
            rejectResponse(error instanceof Error ? error : new Error('agent-unreachable'))
          },
        )
      })
      const agentLatencyMs = Math.max(0, Math.round(performance.now() - agentStartedAt))
      if (timedOut || !response.ok) {
        return c.json(degradedDiagnostics(startedAt, agentLatencyMs, timedOut))
      }
      const body: unknown = await response.json().catch(() => null)
      return c.json(sanitizeAgentDiagnostics(body, startedAt, agentLatencyMs))
    } catch {
      const agentLatencyMs = Math.max(0, Math.round(performance.now() - agentStartedAt))
      return c.json(degradedDiagnostics(startedAt, agentLatencyMs, timedOut))
    } finally {
      c.req.raw.signal.removeEventListener('abort', onAbort)
    }
  })

  app.all('/api/*', (c) => agent(c.req.raw, c.get('user').id))
  finishRoutes(app)
  return app
}
