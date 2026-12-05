import { afterEach, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import type { DiagnosticsReport } from '@bangent/protocol'
import { createClient } from '@bangent/sdk'
import { createSandboxService } from '@bangent/sandbox/service'
import { PlatformAccess } from '@bangent/internal/platform-access'
import { createAgentApp } from '../../../agent/src/app'
import { AttachmentStore } from '../../../agent/src/attachments/attachment-store'
import { startPiService } from '../../../agent/src/service'
import { SessionStore } from '../../../agent/src/sessions/session-store'
import { UsageStore } from '../../../agent/src/usage/usage-store'
import { agentClient } from '../../src/agent-client'
import { createChatApp } from '../../src/app'
import { AuthService } from '../../src/auth/auth'
import { ownerEmail, ownerPassword, signedIn } from '../auth/helpers'
import { agentDirOf, boot, cleanup, idlePi, parseTestBody, projectsOf, put, tempBase } from '../helpers'
import type { Booted } from '../helpers'

const secretApiKey = 'sk-secret-diagnostics-api-key-987654321'
const secretOAuthToken = 'oauth-secret-diagnostics-token-123456789'
const secretSandboxToken = 'sandbox-secret-token-diagnostics-0123456789'
const secretSandboxUrl = 'http://sandbox-internal.local:49123'

const booted: Array<Booted> = []
const closers: Array<() => Promise<void> | void> = []

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) {await close()}
  for (const server of booted.splice(0)) {await server.close()}
  cleanup()
})

function assertNoSensitiveData(rawText: string, base: string) {
  for (const forbidden of [
    secretApiKey,
    secretOAuthToken,
    secretSandboxToken,
    secretSandboxUrl,
    'sandbox-internal.local',
    '49123',
    base,
    agentDirOf(base),
    projectsOf(base),
  ]) {
    expect(rawText).not.toContain(forbidden)
  }
}

async function signedInChatApp(base: string, agent: (request: Request, owner?: string) => Promise<Response>, diagnosticsTimeoutMs?: number) {
  const databasePath = join(base, 'data', 'bangent.sqlite')
  const auth = new AuthService({ path: databasePath })
  closers.push(() => auth.close())
  await auth.setup({ email: ownerEmail, password: ownerPassword })
  const login = await auth.login({ email: ownerEmail, password: ownerPassword, ip: 'test' })
  if (!login.ok) {throw new Error('login failed')}
  const api = createChatApp({
    auth,
    access: new PlatformAccess(),
    agent,
    ...(diagnosticsTimeoutMs !== undefined && { diagnosticsTimeoutMs }),
  })
  return { api, app: signedIn(api, login.session) }
}

describe('GET /api/settings/diagnostics', () => {
  test('requires owner authentication while keeping GET /api/health public', async () => {
    const base = tempBase()
    const server = await boot(base)
    booted.push(server)

    const unauth = await server.api.fetch(new Request('http://localhost/api/settings/diagnostics'))
    expect(unauth.status).toBe(401)

    const health = await server.api.fetch(new Request('http://localhost/api/health'))
    expect([health.status, await health.json()]).toEqual([200, { ok: true }])
  })

  test('reports ready server, agent, local sandbox, and default model via API and SDK', async () => {
    const base = tempBase()
    put(join(agentDirOf(base), 'models.json'), {
      providers: {
        secretProvider: {
          baseUrl: 'https://private-gateway.internal/v1',
          api: 'openai-completions',
          apiKey: secretApiKey,
          headers: { authorization: `Bearer ${secretOAuthToken}` },
          models: [],
        },
      },
    })
    const server = await boot(base)
    booted.push(server)

    const response = await server.request('GET', '/api/settings/diagnostics')
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const raw = await response.text()
    assertNoSensitiveData(raw, base)
    expect(raw).not.toContain('private-gateway.internal')

    const report = parseTestBody<DiagnosticsReport>(raw)
    expect(typeof report.checkedAt).toBe('number')
    expect(report.checkedAt).toBeGreaterThan(0)
    expect(report.server.status).toBe('ok')
    expect(report.server.code).toBe('ready')
    expect(report.server.latencyMs).toBeGreaterThanOrEqual(0)
    expect(report.agent.status).toBe('ok')
    expect(report.agent.code).toBe('ready')
    expect(report.agent.latencyMs).toBeGreaterThanOrEqual(0)
    expect(report.sandbox).toEqual({ status: 'ok', mode: 'local', latencyMs: 0, code: 'local' })
    expect(report.model).toEqual({ status: 'ready', provider: 'fake', model: 'fake-1', code: 'ready' })

    const sdk = createClient({
      baseUrl: 'http://localhost',
      fetch: (input, init) => server.app.fetch(new Request(input, init)),
    })
    const viaSdk = await sdk.settings.diagnostics()
    expect(viaSdk.server.status).toBe('ok')
    expect(viaSdk.agent.status).toBe('ok')
    expect(viaSdk.sandbox.mode).toBe('local')
    expect(viaSdk.model).toEqual({ status: 'ready', provider: 'fake', model: 'fake-1', code: 'ready' })
  })

  test('reports needs-setup when Pi has no configured default model', async () => {
    const base = tempBase()
    const server = await boot(base, { env: { BANGENT_PROVIDER: 'pi' } })
    booted.push(server)

    const response = await server.request('GET', '/api/settings/diagnostics')
    expect(response.status).toBe(200)
    const raw = await response.text()
    assertNoSensitiveData(raw, base)
    const report = parseTestBody<DiagnosticsReport>(raw)

    expect(report.server.status).toBe('ok')
    expect(report.agent.status).toBe('needs-setup')
    expect(report.agent.code).toBe('needs-setup')
    expect(report.sandbox).toEqual({ status: 'ok', mode: 'local', latencyMs: 0, code: 'local' })
    expect(report.model).toEqual({ status: 'needs-setup', provider: null, model: null, code: 'needs-setup' })
  })

  test('probes remote sandbox /health when configured (reachable, unreachable, timeout) without leaking token or URL', async () => {
    const baseReachable = tempBase()
    const sandbox = createSandboxService({ token: secretSandboxToken })
    closers.push(() => sandbox.close())

    const reachableServer = await boot(baseReachable, {
      env: {
        BANGENT_SANDBOX_URL: secretSandboxUrl,
        BANGENT_SANDBOX_TOKEN: secretSandboxToken,
      },
      sandboxFetch: (request) => sandbox.fetch(request),
    })
    booted.push(reachableServer)

    const reachableRes = await reachableServer.request('GET', '/api/settings/diagnostics')
    expect(reachableRes.status).toBe(200)
    const reachableRaw = await reachableRes.text()
    assertNoSensitiveData(reachableRaw, baseReachable)
    expect(reachableServer.logs.join('\n')).not.toContain(secretSandboxToken)
    const reachableReport = parseTestBody<DiagnosticsReport>(reachableRaw)
    expect(reachableReport.sandbox.status).toBe('ok')
    expect(reachableReport.sandbox.mode).toBe('remote')
    expect(reachableReport.sandbox.code).toBe('remote')
    expect(reachableReport.sandbox.latencyMs).toBeGreaterThanOrEqual(0)

    const baseDown = tempBase()
    const downServer = await boot(baseDown, {
      env: {
        BANGENT_SANDBOX_URL: secretSandboxUrl,
        BANGENT_SANDBOX_TOKEN: secretSandboxToken,
      },
      sandboxFetch: () => Promise.reject(new Error(`ECONNREFUSED ${secretSandboxUrl} token=${secretSandboxToken}`)),
    })
    booted.push(downServer)

    const downRes = await downServer.request('GET', '/api/settings/diagnostics')
    expect(downRes.status).toBe(200)
    const downRaw = await downRes.text()
    assertNoSensitiveData(downRaw, baseDown)
    const downReport = parseTestBody<DiagnosticsReport>(downRaw)
    expect(downReport.server.status).toBe('ok')
    expect(downReport.agent.status).toBe('ok')
    expect(downReport.sandbox.status).toBe('unreachable')
    expect(downReport.sandbox.mode).toBe('remote')
    expect(downReport.sandbox.code).toBe('sandbox-unreachable')
    expect(downReport.model.status).toBe('ready')

    const baseTimeout = tempBase()
    const dataDir = join(baseTimeout, 'data')
    const databasePath = join(dataDir, 'bangent.sqlite')
    const pi = await startPiService({
      env: {
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        HOME: join(baseTimeout, 'home'),
        BANGENT_WORKSPACE_ROOT: projectsOf(baseTimeout),
        BANGENT_SANDBOX_URL: secretSandboxUrl,
        BANGENT_SANDBOX_TOKEN: secretSandboxToken,
      },
      cwd: baseTimeout,
      home: join(baseTimeout, 'home'),
      dataDir,
      databasePath,
      agentDir: agentDirOf(baseTimeout),
      diagnosticsTimeoutMs: 40,
      sandboxFetch: () => new Promise<Response>(() => {}),
      log: () => {},
    })
    closers.push(() => pi.close())
    const sessions = new SessionStore({ path: databasePath })
    closers.push(() => sessions.close())
    const attachments = new AttachmentStore({ path: databasePath, root: join(dataDir, 'attachments') })
    closers.push(() => attachments.close())
    const usage = new UsageStore({ path: databasePath })
    closers.push(() => usage.close())
    const authorization = 'Bearer test-agent'
    const worker = createAgentApp({ authorization, pi, sessions, attachments, usage })
    const { app } = await signedInChatApp(baseTimeout, agentClient('http://agent', authorization, async (r) => worker.fetch(r)))

    const started = performance.now()
    const timeoutRes = await app.fetch(new Request('http://localhost/api/settings/diagnostics'))
    const elapsed = performance.now() - started
    expect(timeoutRes.status).toBe(200)
    expect(elapsed).toBeLessThan(1000)
    const timeoutRaw = await timeoutRes.text()
    assertNoSensitiveData(timeoutRaw, baseTimeout)
    const timeoutReport = parseTestBody<DiagnosticsReport>(timeoutRaw)
    expect(timeoutReport.sandbox.status).toBe('unreachable')
    expect(timeoutReport.sandbox.mode).toBe('remote')
    expect(timeoutReport.sandbox.code).toBe('timeout')
  })

  test('degrades cleanly to 200 when agent is unreachable, unavailable, or times out, and strips untrusted fields', async () => {
    const baseDown = tempBase()
    const { app: downApp } = await signedInChatApp(
      baseDown,
      agentClient('http://agent', 'Bearer test-agent', () => Promise.reject(new Error(`dial failed ${secretSandboxToken}`))),
    )
    const downRes = await downApp.fetch(new Request('http://localhost/api/settings/diagnostics'))
    expect(downRes.status).toBe(200)
    const downRaw = await downRes.text()
    assertNoSensitiveData(downRaw, baseDown)
    const downReport = parseTestBody<DiagnosticsReport>(downRaw)
    expect(downReport.server.status).toBe('ok')
    expect(downReport.agent.status).toBe('unreachable')
    expect(downReport.agent.code).toBe('agent-unreachable')
    expect(downReport.sandbox).toEqual({ status: 'unknown', mode: 'unknown', latencyMs: 0, code: 'agent-unreachable' })
    expect(downReport.model).toEqual({ status: 'unknown', provider: null, model: null, code: 'agent-unreachable' })

    const baseTimeout = tempBase()
    const { app: timeoutApp } = await signedInChatApp(
      baseTimeout,
      agentClient('http://agent', 'Bearer test-agent', () => new Promise<Response>(() => {})),
      40,
    )
    const started = performance.now()
    const timeoutRes = await timeoutApp.fetch(new Request('http://localhost/api/settings/diagnostics'))
    expect(timeoutRes.status).toBe(200)
    expect(performance.now() - started).toBeLessThan(1000)
    const timeoutReport = parseTestBody<DiagnosticsReport>(await timeoutRes.text())
    expect(timeoutReport.server.status).toBe('ok')
    expect(timeoutReport.agent.status).toBe('unreachable')
    expect(timeoutReport.agent.code).toBe('timeout')
    expect(timeoutReport.sandbox).toEqual({ status: 'unknown', mode: 'unknown', latencyMs: 0, code: 'timeout' })
    expect(timeoutReport.model).toEqual({ status: 'unknown', provider: null, model: null, code: 'agent-unreachable' })

    const baseUnavailable = tempBase()
    const pi = idlePi(projectsOf(baseUnavailable), agentDirOf(baseUnavailable))
    pi.settings.diagnostics = async () => ({
      agent: { status: 'unreachable', latencyMs: 0, code: 'pi-unavailable' },
      sandbox: { status: 'ok', mode: 'local', latencyMs: 0, code: 'local' },
      model: { status: 'unavailable', provider: `/secret/${secretApiKey}`, model: secretSandboxUrl, code: 'pi-unavailable' },
    })
    closers.push(() => pi.close())
    const databasePath = join(baseUnavailable, 'data', 'bangent.sqlite')
    const sessions = new SessionStore({ path: databasePath })
    closers.push(() => sessions.close())
    const attachments = new AttachmentStore({ path: databasePath, root: join(baseUnavailable, 'data', 'attachments') })
    closers.push(() => attachments.close())
    const usage = new UsageStore({ path: databasePath })
    closers.push(() => usage.close())
    const authorization = 'Bearer test-agent'
    const worker = createAgentApp({ authorization, pi, sessions, attachments, usage })
    const { app: unavailableApp } = await signedInChatApp(baseUnavailable, agentClient('http://agent', authorization, async (r) => worker.fetch(r)))

    const unavailableRes = await unavailableApp.fetch(new Request('http://localhost/api/settings/diagnostics'))
    expect(unavailableRes.status).toBe(200)
    const unavailableRaw = await unavailableRes.text()
    assertNoSensitiveData(unavailableRaw, baseUnavailable)
    const unavailableReport = parseTestBody<DiagnosticsReport>(unavailableRaw)
    expect(unavailableReport.server.status).toBe('ok')
    expect(unavailableReport.agent.status).toBe('unreachable')
    expect(unavailableReport.agent.code).toBe('pi-unavailable')
    expect(unavailableReport.model).toEqual({ status: 'unavailable', provider: null, model: null, code: 'pi-unavailable' })
  })

  test('rejects forged, malformed, and session-scoped Bearer credentials with 401 without leaking internals', async () => {
    const base = tempBase()
    const ownerKey = 'owner-diagnostics-test-key-012345'
    put(join(agentDirOf(base), 'models.json'), {
      providers: {
        secretProvider: {
          baseUrl: 'https://private-gateway.internal/v1',
          api: 'openai-completions',
          apiKey: secretApiKey,
          headers: { authorization: `Bearer ${secretOAuthToken}` },
          models: [],
        },
      },
    })
    const server = await boot(base, { env: { BANGENT_API_KEY: ownerKey } })
    booted.push(server)
    const sessionId = await server.session()
    const scopedKey = server.pi.platformAccess!.sessionKey(sessionId)

    // Sanity check: the session-scoped key really works on its own session, just not on diagnostics.
    const allowed = await server.api.fetch(new Request(`http://localhost/api/sessions/${sessionId}`, {
      headers: { authorization: `Bearer ${scopedKey}` },
    }))
    expect(allowed.status).toBe(200)

    for (const header of [
      'Bearer forged-invalid-token',
      'Bearer ',
      'Basic dXNlcjpwYXNz',
      `Bearer ${scopedKey}`,
    ]) {
      const response = await server.api.fetch(new Request('http://localhost/api/settings/diagnostics', {
        headers: { authorization: header },
      }))
      expect(response.status).toBe(401)
      const raw = await response.text()
      assertNoSensitiveData(raw, base)
      expect(raw).not.toContain(ownerKey)
      expect(raw).not.toContain('checkedAt')
      expect(raw).not.toContain('sandbox')
      expect(raw).not.toContain('private-gateway.internal')
      expect(parseTestBody<{ error: { code: string; message: string } }>(raw)).toEqual({
        error: { code: 'unauthorized', message: 'Sign in to continue.' },
      })
    }
  })

  test('enforces bounded timeout across agent response body reading and cancels unread or late streams', async () => {
    // 1. Headers arrive immediately, body stalls past diagnosticsTimeoutMs.
    const baseStall = tempBase()
    let stalledBodyCancelled = false
    const { app: stallApp } = await signedInChatApp(
      baseStall,
      async () => new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"agent":'))
        },
        cancel() {
          stalledBodyCancelled = true
        },
      }), { status: 200, headers: { 'content-type': 'application/json' } }),
      40,
    )
    const started = performance.now()
    const stallRes = await stallApp.fetch(new Request('http://localhost/api/settings/diagnostics'))
    expect(stallRes.status).toBe(200)
    expect(stallRes.headers.get('cache-control')).toBe('no-store')
    expect(performance.now() - started).toBeLessThan(1000)
    const stallReport = parseTestBody<DiagnosticsReport>(await stallRes.text())
    expect(stallReport.server.status).toBe('ok')
    expect(stallReport.agent.status).toBe('unreachable')
    expect(stallReport.agent.code).toBe('timeout')
    expect(stallReport.sandbox).toEqual({ status: 'unknown', mode: 'unknown', latencyMs: 0, code: 'timeout' })
    expect(stallReport.model).toEqual({ status: 'unknown', provider: null, model: null, code: 'agent-unreachable' })
    expect(stalledBodyCancelled).toBe(true)

    // 2. Non-2xx response cancels its unread body stream cleanly.
    const baseNonOk = tempBase()
    let nonOkCancelled = false
    const { app: nonOkApp } = await signedInChatApp(
      baseNonOk,
      async () => new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(`{"error":"${secretSandboxToken}"}`))
        },
        cancel() {
          nonOkCancelled = true
        },
      }), { status: 503, headers: { 'content-type': 'application/json' } }),
    )
    const nonOkRes = await nonOkApp.fetch(new Request('http://localhost/api/settings/diagnostics'))
    expect(nonOkRes.status).toBe(200)
    const nonOkRaw = await nonOkRes.text()
    assertNoSensitiveData(nonOkRaw, baseNonOk)
    expect(parseTestBody<DiagnosticsReport>(nonOkRaw).agent.code).toBe('agent-unreachable')
    expect(nonOkCancelled).toBe(true)

    // 3. Response resolving after header timeout still has its stream cancelled.
    const baseLate = tempBase()
    let lateCancelled = false
    let releaseLate: ((response: Response) => void) | undefined
    const { app: lateApp } = await signedInChatApp(
      baseLate,
      () => new Promise<Response>((resolveResponse) => {
        releaseLate = resolveResponse
      }),
      30,
    )
    const lateRes = await lateApp.fetch(new Request('http://localhost/api/settings/diagnostics'))
    expect(lateRes.status).toBe(200)
    expect(parseTestBody<DiagnosticsReport>(await lateRes.text()).agent.code).toBe('timeout')
    releaseLate?.(new Response(new ReadableStream<Uint8Array>({
      start() {},
      cancel() {
        lateCancelled = true
      },
    }), { status: 200, headers: { 'content-type': 'application/json' } }))
    await Bun.sleep(20)
    expect(lateCancelled).toBe(true)
  })

  test('aborts agent diagnostics chain on server timeout or client disconnect and skips subsequent local config refresh', async () => {
    const base = tempBase()
    const logs: Array<string> = []
    let sandboxAborts = 0
    let respondHealthy = false
    const sandboxFetch = (request: Request) => {
      if (respondHealthy) {
        return Promise.resolve(Response.json({ ok: true }))
      }
      return new Promise<Response>((_resolve, reject) => {
        const onAbort = () => {
          sandboxAborts += 1
          reject(new Error('aborted'))
        }
        if (request.signal.aborted) {
          onAbort()
          return
        }
        request.signal.addEventListener('abort', onAbort, { once: true })
      })
    }

    const pi = await startPiService({
      env: {
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        HOME: join(base, 'home'),
        BANGENT_PROVIDER: 'fake',
        BANGENT_WORKSPACE_ROOT: projectsOf(base),
        BANGENT_SANDBOX_URL: secretSandboxUrl,
        BANGENT_SANDBOX_TOKEN: secretSandboxToken,
      },
      cwd: base,
      home: join(base, 'home'),
      dataDir: join(base, 'data'),
      databasePath: join(base, 'data', 'bangent.sqlite'),
      agentDir: agentDirOf(base),
      diagnosticsTimeoutMs: 5000,
      sandboxFetch,
      log: (line) => { logs.push(line) },
    })
    closers.push(() => pi.close())
    expect(pi.config.status).toBe('ready')
    expect(pi.config.error).toBeUndefined()

    // Mutate agentDir models.json so a subsequent refresh() would record a parse error and log it.
    await Bun.write(join(agentDirOf(base), 'models.json'), '{invalid-json')
    logs.length = 0

    const databasePath = join(base, 'data', 'bangent.sqlite')
    const sessions = new SessionStore({ path: databasePath })
    closers.push(() => sessions.close())
    const attachments = new AttachmentStore({ path: databasePath, root: join(base, 'data', 'attachments') })
    closers.push(() => attachments.close())
    const usage = new UsageStore({ path: databasePath })
    closers.push(() => usage.close())
    const authorization = 'Bearer test-agent'
    const worker = createAgentApp({ authorization, pi, sessions, attachments, usage })

    // 1. Server timeout cancels the agent diagnostics probe and skips local refresh.
    const { app: timeoutApp } = await signedInChatApp(
      base,
      agentClient('http://agent', authorization, async (r) => worker.fetch(r)),
      40,
    )
    const timeoutRes = await timeoutApp.fetch(new Request('http://localhost/api/settings/diagnostics'))
    expect(timeoutRes.status).toBe(200)
    expect(timeoutRes.headers.get('cache-control')).toBe('no-store')
    const timeoutReport = parseTestBody<DiagnosticsReport>(await timeoutRes.text())
    expect(timeoutReport.agent.code).toBe('timeout')
    expect(timeoutReport.sandbox.code).toBe('timeout')
    await Bun.sleep(40)
    expect(sandboxAborts).toBe(1)
    expect(logs).toEqual([])
    expect(pi.config.error).toBeUndefined()

    // 2. Client disconnect (aborted request signal) propagates to the agent and skips local refresh.
    const { app: clientAbortApp } = await signedInChatApp(
      base,
      agentClient('http://agent', authorization, async (r) => worker.fetch(r)),
      5000,
    )
    const clientController = new AbortController()
    setTimeout(() => clientController.abort(), 25)
    const abortedRes = await clientAbortApp.fetch(
      new Request('http://localhost/api/settings/diagnostics', { signal: clientController.signal }),
    )
    expect(abortedRes.status).toBe(200)
    expect(parseTestBody<DiagnosticsReport>(await abortedRes.text()).agent.code).toBe('agent-unreachable')
    await Bun.sleep(40)
    expect(sandboxAborts).toBe(2)
    expect(logs).toEqual([])
    expect(pi.config.error).toBeUndefined()

    // 3. Pre-aborted signal on agent diagnostics rejects immediately without touching sandbox or local refresh.
    let preAbortedError: unknown
    try {
      await pi.settings.diagnostics({ signal: AbortSignal.abort() })
    } catch (error) {
      preAbortedError = error
    }
    expect(preAbortedError).toBeInstanceOf(Error)
    expect(sandboxAborts).toBe(2)
    expect(logs).toEqual([])
    expect(pi.config.error).toBeUndefined()

    // 4. Control: an un-aborted diagnostics call runs refresh() and observes the mutated models.json.
    respondHealthy = true
    const liveReport = await pi.settings.diagnostics()
    expect(liveReport.sandbox.status).toBe('ok')
    expect(pi.config.error).toContain('models.json')
    expect(logs.length).toBeGreaterThan(0)
  })
})
