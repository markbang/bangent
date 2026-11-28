import { dirname, join, resolve } from 'node:path'
import { createChatApp } from './app'
import { AttachmentStore, defaultAttachmentsRoot } from './attachments/attachment-store'
import { AuthService, parsePositiveMs, setupTokenLine } from './auth/auth'
import { RunStore } from './chat/run-store'
import { defaultDatabasePath } from './db/database'
import { defaultFilesRoot } from './files/list-files'
import { startLocalProvider } from './local/provider'
import { SessionStore } from './sessions/session-store'
import { OwnerSettingsStore } from './settings/owner-store'

export type ApiServer = {
  /** The Hono app that owns `/api`. */
  app: ReturnType<typeof createChatApp>
  auth: AuthService
  /** Stops the provider's runs and closes the stores. */
  close(): Promise<void>
}

function fakeDelayMs(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined
  const value = Number(raw)
  if (!(Number.isFinite(value) && value >= 0)) throw new Error(`FAKE_DELAY_MS must be a non-negative number of milliseconds, got "${raw}".`)
  return value
}

/** The server's `/api`, configured from the environment: one database, its stores, the files root and the local provider. Shared by `server.ts` and `dev-api.ts`. */
/** `BANGENT_SESSION_IDLE_MS` and `BANGENT_SESSION_ABSOLUTE_MS`, defaults 12 hours and 30 days. */
export function authTimeouts(env: Record<string, string | undefined> = process.env): { idleMs?: number; absoluteMs?: number } {
  const idleMs = parsePositiveMs('BANGENT_SESSION_IDLE_MS', env.BANGENT_SESSION_IDLE_MS)
  const absoluteMs = parsePositiveMs('BANGENT_SESSION_ABSOLUTE_MS', env.BANGENT_SESSION_ABSOLUTE_MS)
  return { ...(idleMs !== undefined && { idleMs }), ...(absoluteMs !== undefined && { absoluteMs }) }
}

/** The server's `/api`, configured from the environment: one database, its stores, the files root and the local provider. Shared by `server.ts` and `dev-api.ts`. */
export async function startApiServer(): Promise<ApiServer> {
  const databasePath = defaultDatabasePath()
  const dataDir = dirname(resolve(databasePath))
  const settingsStore = new OwnerSettingsStore({ path: databasePath, legacyPath: join(dataDir, 'settings.json') })
  const local = await startLocalProvider({ dataDir, databasePath, settingsSource: () => settingsStore, fakeDelayMs: fakeDelayMs(process.env.FAKE_DELAY_MS) })
  const auth = new AuthService({ path: databasePath, ...authTimeouts(), onOwnerCreated: (db, userId) => settingsStore.claim(db, userId) })
  const store = new RunStore({ path: databasePath })
  const sessions = new SessionStore({ path: databasePath })
  const attachments = new AttachmentStore({ path: databasePath, root: defaultAttachmentsRoot() })
  const app = createChatApp({ auth, provider: local.provider, config: local.config, settings: local.settings, store, sessions, filesRoot: defaultFilesRoot(), attachments })
  const token = auth.rotateSetupToken()
  if (token !== undefined) console.log(setupTokenLine(token))
  return {
    app,
    auth,
    async close() {
      await local.close()
      store.close()
      sessions.close()
      attachments.close()
      auth.close()
      settingsStore.close()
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
