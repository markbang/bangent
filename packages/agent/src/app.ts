import { Hono } from 'hono';
import type { AttachmentStore } from './attachments/attachment-store';
import { healthOf } from './health'
import type { PiService } from './service'
import { sharedSession } from './sessions/shared-session'
import { deletedSessions, restoreWindowMs as defaultRestoreWindowMs } from './sessions/deleted-sessions'
import type { SessionStore } from './sessions/session-store'
import type { UsageStore } from './usage/usage-store'
import { ApiError, finishRoutes } from '@bangent/internal/http'
import { authorized, ownerHeader } from '@bangent/internal/agent-link'
import { sessionAccess } from './routes/context'
import type { AgentEnv, RouteDeps } from './routes/context'
import { settingsRoutes } from './routes/settings'
import { usageRoutes } from './routes/usage'
import { projectRoutes } from './routes/projects'
import { sessionRoutes } from './routes/sessions'
import { transcriptRoutes } from './routes/transcript'
import { commandRoutes } from './routes/commands'
import { attachmentRoutes } from './routes/attachments'
import { fileRoutes } from './routes/files'

export type AgentAppOptions = {
  authorization: string
  pi: PiService
  sessions: SessionStore
  attachments: AttachmentStore
  usage: UsageStore
  /** Interval of the `: ping` SSE comment that keeps idle proxies and Bun from closing a quiet stream. */
  heartbeatMs?: number
  /** Maximum queued events per SSE connection before sending `bangent_reset` and closing. */
  sseQueueLimit?: number
  /** How long a deleted session can be restored before it is removed. */
  restoreWindowMs?: number
}

export type { AgentEnv } from './routes/context'

export function createAgentApp({
  authorization, pi, sessions, attachments, usage, heartbeatMs = 15_000, sseQueueLimit = 1000, restoreWindowMs = defaultRestoreWindowMs,
}: AgentAppOptions) {
  const app = new Hono<AgentEnv>()
  const { hosts } = pi
  const deleted = deletedSessions({ store: sessions, attachments, windowMs: restoreWindowMs })
  const deps: RouteDeps = { pi, sessions, attachments, usage, heartbeatMs, sseQueueLimit, deleted }

  app.get('/health', (c) => {
    const ok = healthOf(pi.config).healthy
    return c.json({ ok }, ok ? 200 : 503)
  })
  app.use('*', async (c, next) => {
    if (!authorized(c.req.header('authorization'), authorization)) {return c.body(null, 401)}
    await next()
  })
  app.get('/api/shared/sessions/:id', (c) => {
    const id = c.req.param('id')
    c.header('cache-control', 'no-store')
    const row = sessions.shared(id)
    if (!row) {throw new ApiError(404, 'session-not-found', 'Shared session not found.')}
    const host = hosts.get(id)
    return c.json(sharedSession(row, host?.sessionFile === row.pi_session_file ? host?.view : undefined, {
      chinese: c.req.header('accept-language') === 'zh',
      attachmentsRoot: attachments.root,
      hasAttachment: (sessionId, attachmentId) => attachments.has(sessionId, attachmentId),
    }))
  })
  app.use('*', async (c, next) => {
    const owner = c.req.header(ownerHeader)
    if (!owner) {return c.body(null, 401)}
    c.set('owner', owner)
    await next()
  })

  const access = sessionAccess(deps)
  app.use('/api/sessions/*', async (c, next) => {
    try { await next() } finally { access.activity.done(c.req.raw) }
  })
  settingsRoutes(app, deps)
  usageRoutes(app, deps)
  projectRoutes(app, deps, access)
  sessionRoutes(app, deps, access)
  transcriptRoutes(app, deps, access)
  commandRoutes(app, deps, access)
  attachmentRoutes(app, deps, access)
  fileRoutes(app, access)

  finishRoutes(app)
  return app
}
