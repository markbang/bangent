import { dirname, resolve } from 'node:path'
import { createChatApp } from './app'
import { AttachmentStore, defaultAttachmentsRoot } from './attachments/attachment-store'
import { AuthService, parsePositiveMs } from './auth/auth'
import { defaultDatabasePath } from './db/database'
import { startPiService } from './service'
import { adoptEarlierSessions } from './sessions/legacy'
import { resumeInterruptedRuns } from './sessions/resume-runs'
import { SessionStore } from './sessions/session-store'

export type ApiServer = {
  /** The Hono app that owns `/api`. */
  app: ReturnType<typeof createChatApp>
  auth: AuthService
  /** Closes idle Pis and leaves running ones in flight for the next start (ADR 0020), then closes the stores. */
  close(): Promise<void>
}

/** `BANGENT_SESSION_IDLE_MS` and `BANGENT_SESSION_ABSOLUTE_MS`, defaults 12 hours and 30 days. */
export function authTimeouts(env: Record<string, string | undefined> = process.env): { idleMs?: number; absoluteMs?: number } {
  const idleMs = parsePositiveMs('BANGENT_SESSION_IDLE_MS', env.BANGENT_SESSION_IDLE_MS)
  const absoluteMs = parsePositiveMs('BANGENT_SESSION_ABSOLUTE_MS', env.BANGENT_SESSION_ABSOLUTE_MS)
  return { ...(idleMs !== undefined && { idleMs }), ...(absoluteMs !== undefined && { absoluteMs }) }
}

/** The server's `/api`, configured from the environment: one database, its stores and Pi. Shared by `apps/web/server.ts` and `serve.ts`. */
export async function startApiServer(apiPort = Number(process.env.PORT ?? 3000)): Promise<ApiServer> {
  const databasePath = defaultDatabasePath()
  const dataDir = dirname(resolve(databasePath))
  const pi = await startPiService({ dataDir, databasePath, apiPort })
  const auth = new AuthService({ path: databasePath, ...authTimeouts() })
  const sessions = new SessionStore({ path: databasePath })
  const adopted = adoptEarlierSessions({ store: sessions, dataDir, workspaceRoot: pi.projects.root })
  if (adopted !== undefined) console.log(adopted)
  const attachments = new AttachmentStore({ path: databasePath, root: defaultAttachmentsRoot() })
  const app = createChatApp({ auth, pi, sessions, attachments })
  void resumeInterruptedRuns({ store: sessions, hosts: pi.hosts })
  if (auth.setupRequired()) console.log('bangent: no account yet; the first visit to /setup creates the admin account and closes registration.')
  return {
    app,
    auth,
    async close() {
      await pi.suspend()
      sessions.close()
      attachments.close()
      auth.close()
    },
  }
}

export const isApi = (pathname: string) => pathname === '/api' || pathname.startsWith('/api/')

/** Stops the HTTP server, then the API, on SIGINT or SIGTERM. */
export function closeOnSignal(server: { stop(force?: boolean): Promise<void> }, api: ApiServer): void {
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      void server
        .stop(true)
        .then(() => api.close())
        .catch((error: unknown) => console.error('shutdown failed', error))
        .finally(() => process.exit(0))
    })
  }
}
