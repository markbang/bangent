import { dirname, resolve } from 'node:path'
import { createChatApp } from './app'
import { AttachmentStore, defaultAttachmentsRoot } from './attachments/attachment-store'
import { RunStore } from './chat/run-store'
import { defaultDatabasePath } from './db/database'
import { defaultFilesRoot } from './files/list-files'
import { startLocalProvider } from './local/provider'
import { SessionStore } from './sessions/session-store'

export type ApiServer = {
  /** The Hono app that owns `/api`. */
  app: ReturnType<typeof createChatApp>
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
export async function startApiServer(): Promise<ApiServer> {
  const databasePath = defaultDatabasePath()
  const local = await startLocalProvider({ dataDir: dirname(resolve(databasePath)), databasePath, fakeDelayMs: fakeDelayMs(process.env.FAKE_DELAY_MS) })
  const store = new RunStore({ path: databasePath })
  const sessions = new SessionStore({ path: databasePath })
  const attachments = new AttachmentStore({ path: databasePath, root: defaultAttachmentsRoot() })
  const app = createChatApp({ provider: local.provider, config: local.config, settings: local.settings, store, sessions, filesRoot: defaultFilesRoot(), attachments })
  return {
    app,
    async close() {
      await local.close()
      store.close()
      sessions.close()
      attachments.close()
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
