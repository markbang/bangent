import { applyRecord, createSessionView } from '@bangent/protocol';
import type { PromptBody, SessionAnswer, SessionRecord, SessionSnapshot, SessionView } from '@bangent/protocol';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createChatApp } from '../src/app'
import { AttachmentStore } from '../../agent/src/attachments/attachment-store'
import { AuthService } from '../src/auth/auth'
import { SessionHosts } from '../../agent/src/pi/hosts'
import { ProjectTrust } from '../../agent/src/pi/trust'
import { Projects } from '../../agent/src/projects/projects'
import { startPiService } from '../../agent/src/service';
import type { PiService } from '../../agent/src/service';
import { adoptEarlierSessions } from '../../agent/src/sessions/legacy'
import { resumeInterruptedRuns } from '../../agent/src/sessions/resume-runs'
import { SessionStore } from '../../agent/src/sessions/session-store'
import { trackUsage } from '../../agent/src/usage/track-usage'
import { UsageStore } from '../../agent/src/usage/usage-store'
import { ownerEmail, ownerPassword, signedIn } from './auth/helpers'

import { createAgentApp } from '../../agent/src/app';
import type { AgentAppOptions } from '../../agent/src/app';
import { agentClient } from '../src/agent-client'
import { PlatformAccess } from '@bangent/internal/platform-access'

export function testApp({ auth, ...options }: Omit<AgentAppOptions, 'authorization'> & { auth: AuthService }) {
  const authorization = 'Bearer test-agent'
  const worker = createAgentApp({ ...options, authorization })
  return createChatApp({ auth, access: options.pi.platformAccess ?? new PlatformAccess(), agent: agentClient('http://agent', authorization, async (r) => worker.fetch(r)) })
}

const bases: Array<string> = []

/** A fresh directory for one server's data, agent directory, home and projects; `cleanup` removes it. */
export function tempBase(): string {
  const base = mkdtempSync(join(tmpdir(), 'bangent-test-'))
  bases.push(base)
  return base
}

export function cleanup(): void {
  for (const base of bases.splice(0)) {rmSync(base, { recursive: true, force: true })}
}

export const agentDirOf = (base: string) => join(base, 'agent')
export const projectsOf = (base: string) => join(base, 'projects')

/** Writes a file under `base`, creating its directories, as a person or the agent would. */
export function put(path: string, content: unknown): void {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content))
}

/**
 * A server's worth of state on `base`: data, database, Pi's agent directory and projects survive `close()`. Every boot signs in
 * as the owner, whom the first boot sets up; `app` answers as the owner's browser. `BANGENT_PROVIDER` defaults to `fake`: a
 * real Pi on the local stub model.
 */
export async function boot(
  base: string,
  { env = {}, idleMs, agentDir = agentDirOf(base), attachmentsRoot, sandboxFetch, restoreWindowMs, sseQueueLimit }: {
    env?: Record<string, string>; idleMs?: number; agentDir?: string | null; attachmentsRoot?: string
    sandboxFetch?: (request: Request) => Promise<Response>; restoreWindowMs?: number; sseQueueLimit?: number
  } = {},
) {
  const dataDir = join(base, 'data')
  const databasePath = join(dataDir, 'bangent.sqlite')
  const logs: Array<string> = []
  const pi = await startPiService({
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: join(base, 'home'), BANGENT_WORKSPACE_ROOT: projectsOf(base), ...env },
    cwd: base,
    home: join(base, 'home'),
    dataDir,
    databasePath,
    ...(agentDir !== null && { agentDir }),
    ...(idleMs !== undefined && { idleMs }),
    ...(sandboxFetch && { sandboxFetch }),
    platformFetch: async (input, init): Promise<Response> => api.fetch(new Request(input, init)),
    log: (line) => logs.push(line),
  })
  const auth = new AuthService({ path: databasePath })
  if (auth.setupRequired()) {await auth.setup({ email: ownerEmail, password: ownerPassword })}
  const login = await auth.login({ email: ownerEmail, password: ownerPassword, ip: 'test' })
  if (!login.ok) {throw new Error(`boot: signing in failed (${login.reason})`)}
  const sessionStore = new SessionStore({ path: databasePath })
  const adopted = adoptEarlierSessions({ store: sessionStore, dataDir, workspaceRoot: pi.projects.root })
  if (adopted) {logs.push(adopted)}
  const attachments = new AttachmentStore({ path: databasePath, root: attachmentsRoot ?? join(dataDir, 'attachments') })
  const usage = new UsageStore({ path: databasePath })
  const api = testApp({ auth, pi, sessions: sessionStore, attachments, usage, heartbeatMs: 1000, restoreWindowMs, sseQueueLimit })
  const tracked = trackUsage({ usage, hosts: pi.hosts, log: (line) => logs.push(line) })
  const resumed = resumeInterruptedRuns({ store: sessionStore, hosts: pi.hosts, log: (line) => logs.push(line) })
  const app = signedIn(api, login.session)
  const request = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const init: RequestInit = body === undefined ? { method, headers } : { method, headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) }
    return app.fetch(new Request(`http://localhost${path}`, init))
  }
  const call = async <T = unknown>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> => {
    const response = await request(method, path, body)
    return { status: response.status, body: parseTestBody<T>(await response.text()) }
  }
  let closed = false
  return {
    base,
    pi,
    app,
    api,
    logs,
    ownerId: login.session.user.id,
    store: sessionStore,
    request,
    call,
    /** Creates a session in `project` (default the root) and answers its id. */
    async session(project?: string): Promise<string> {
      const { status, body } = await call<SessionAnswer>('POST', '/api/sessions', project === undefined ? {} : { project })
      if (status !== 201) {throw new Error(`creating a session answered ${status}: ${JSON.stringify(body)}`)}
      return body.session.id
    },
    snapshot: async (id: string) => (await call<SessionSnapshot>('GET', `/api/sessions/${id}`)).body,
    prompt: (id: string, text: string, extra: Omit<PromptBody, 'text'> = {}) => call('POST', `/api/sessions/${id}/prompt`, { text, ...extra }),
    /** Opens the session's event stream from `cursor`. */
    events: (id: string, cursor: string, signal?: AbortSignal) =>
      app.fetch(new Request(`http://localhost/api/sessions/${id}/events`, { headers: { 'last-event-id': cursor }, ...(signal && { signal }) })),
    /** Picked up every run the previous server stopped in the middle of. */
    resumed,
    /** Read the usage of every session written before usage was recorded. */
    tracked,
    usage,
    async close() {
      if (closed) {return}
      closed = true
      await Promise.all([resumed, tracked])
      await pi.close()
      sessionStore.close()
      attachments.close()
      usage.close()
      auth.close()
    },
    /** Exits as a deployment stops the server: idle Pis close, running ones are left in flight for the next boot. */
    async stopForRestart() {
      if (closed) {return}
      closed = true
      await Promise.all([resumed, tracked])
      await pi.suspend()
      sessionStore.close()
      attachments.close()
      usage.close()
      auth.close()
    },
  }
}

export function parseTestBody<T = unknown>(text: string): T {
  const value: unknown = text === '' ? undefined : JSON.parse(text)
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test callers specify the expected wire contract.
  return value as T
}

export type Booted = Awaited<ReturnType<typeof boot>>

export type Frame = { id?: string; record: SessionRecord }

/** The SSE frames of a response, as they arrive; comments are skipped. */
export async function* frames<T = SessionRecord>(response: Response): AsyncGenerator<{ id?: string; record: T }> {
  if (!response.body) {throw new Error('Expected an SSE response body')}
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) {return}
      buffer += value
      for (let at = buffer.indexOf('\n\n'); at !== -1; at = buffer.indexOf('\n\n')) {
        const block = buffer.slice(0, at)
        buffer = buffer.slice(at + 2)
        let id: string | undefined
        const data: Array<string> = []
        for (const line of block.split('\n')) {
          if (line.startsWith('id:')) {id = line.slice(3).trim()}
          else if (line.startsWith('data:')) {data.push(line.slice(5).replace(/^ /, ''))}
        }
        if (data.length > 0) {yield { ...(id !== undefined && { id }), record: parseTestBody<T>(data.join('\n')) }}
      }
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

/**
 * Follows a session from its snapshot, folding every record, until `until` holds for the view or `timeoutMs` passes. Answers
 * the view, the records seen and the last event id.
 */
export async function follow(server: Booted, id: string, until: (view: SessionView, record: SessionRecord) => boolean, { from, timeoutMs = 15_000 }: { from?: SessionSnapshot; timeoutMs?: number } = {}) {
  const snapshot = from ?? (await server.snapshot(id))
  let view = snapshot.view ?? createSessionView()
  const records: Array<SessionRecord> = []
  let last = snapshot.cursor ?? ''
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), timeoutMs)
  try {
    const response = await server.events(id, last, abort.signal)
    for await (const frame of frames(response)) {
      records.push(frame.record)
      if (frame.id) {last = frame.id}
      view = applyRecord(view, frame.record)
      if (until(view, frame.record)) {return { view, records, last }}
    }
  } catch (error) {
    if (!abort.signal.aborted) {throw error}
  } finally {
    clearTimeout(timer)
    abort.abort()
  }
  throw new Error(`follow ${id}: the condition did not hold within ${timeoutMs} ms; saw ${records.map((record) => record.type).join(', ')}`)
}

/** Settled: Pi ran a prompt to its end. */
export const settled = (_view: SessionView, record: SessionRecord) => record.type === 'agent_settled'

export const assistantText = (view: SessionView) =>
  view.messages
    .flatMap((message) => (message.role === 'assistant' ? message.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])) : []))
    .join('\n')

/** A `PiService` that never starts Pi, for routes that do not need one. */
export function idlePi(root: string, agentDir: string): PiService {
  const projects = new Projects(root)
  const hosts = new SessionHosts({ start: () => ({ agentDir }) })
  const config = { provider: 'fake', requestedProvider: 'fake', status: 'ready', model: 'fake/fake-1', agentDir, workspaceRoot: projects.root, workspaceRootSource: 'env' } as const
  const view = async () => ({ provider: 'fake' as const, status: 'ready' as const, model: 'fake/fake-1', providers: [], models: [], modelOverrides: {}, agentDir })
  return {
    config: { ...config },
    redact: text => text,
    redactor: () => text => text,
    followUp: { check: async () => 'unavailable', required: async () => 'unavailable' },
    hosts,
    projects,
    trust: new ProjectTrust(agentDir, () => undefined),
    agentDir,
    settings: {
      config: async () => ({ ...config }),
      view,
      diagnostics: async () => ({
        agent: { status: 'ok', latencyMs: 0, code: 'ready' },
        sandbox: { status: 'ok', mode: 'local', latencyMs: 0, code: 'local' },
        model: { status: 'ready', provider: 'fake', model: 'fake-1', code: 'ready' },
      }),
      setProvider: view,
      removeProvider: view,
      setModel: view,
      setModelOverrides: view,
      extensions: async () => [],
      addExtension: async () => [],
      removeExtension: async () => [],
    },
    close: () => hosts.close(),
    suspend: () => hosts.suspend(),
  }
}
