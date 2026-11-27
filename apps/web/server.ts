import { dirname, join, normalize, resolve, sep } from 'node:path'
import { createChatApp } from './server/app'
import { AttachmentStore, defaultAttachmentsRoot } from './server/attachments/attachment-store'
import { RunStore } from './server/chat/run-store'
import { defaultDatabasePath } from './server/db/database'
import { defaultFilesRoot } from './server/files/list-files'
import { startLocalProvider } from './server/local/provider'
import { SessionStore } from './server/sessions/session-store'

type FetchHandler = { fetch(request: Request): Response | Promise<Response> }

const clientDir = join(import.meta.dir, 'dist', 'client')
const serverEntry = join(import.meta.dir, 'dist', 'server', 'server.js')

const app = await import(serverEntry)
  .then((mod: { default: FetchHandler }) => mod.default)
  .catch((error: unknown) => {
    throw new Error(`Cannot load ${serverEntry}. Run \`bun run build\` first.`, { cause: error })
  })

async function staticFile(pathname: string): Promise<Response | undefined> {
  if (pathname === '/' || pathname.endsWith('/')) return undefined
  const path = normalize(join(clientDir, decodeURIComponent(pathname)))
  if (!path.startsWith(clientDir + sep)) return undefined
  const file = Bun.file(path)
  if (!(await file.exists())) return undefined
  const headers = pathname.startsWith('/assets/')
    ? { 'cache-control': 'public, max-age=31536000, immutable' }
    : undefined
  return new Response(file, { headers })
}

const fakeDelayMs = process.env.FAKE_DELAY_MS === undefined ? undefined : Number(process.env.FAKE_DELAY_MS)
if (fakeDelayMs !== undefined && !(Number.isFinite(fakeDelayMs) && fakeDelayMs >= 0)) {
  throw new Error(`FAKE_DELAY_MS must be a non-negative number of milliseconds, got "${process.env.FAKE_DELAY_MS}".`)
}
const databasePath = defaultDatabasePath()
const local = await startLocalProvider({ dataDir: dirname(resolve(databasePath)), databasePath, fakeDelayMs })
const chatApp = createChatApp({
  provider: local.provider,
  config: local.config,
  store: new RunStore({ path: databasePath }),
  sessions: new SessionStore({ path: databasePath }),
  filesRoot: defaultFilesRoot(),
  attachments: new AttachmentStore({ path: databasePath, root: defaultAttachmentsRoot() }),
})

const server = Bun.serve({
  port: Number(process.env.PORT ?? 3000),
  // Seconds. Bun's default of 10 closes an SSE stream before the 15 s heartbeat can keep it open.
  idleTimeout: 30,
  async fetch(request) {
    const { pathname } = new URL(request.url)
    if (pathname === '/api' || pathname.startsWith('/api/')) return chatApp.fetch(request)
    return (await staticFile(pathname)) ?? app.fetch(request)
  },
})

console.log(`bangent web listening on ${server.url}`)

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void server
      .stop(true)
      .then(() => local.close())
      .catch((error: unknown) => console.error('shutdown failed', error))
      .finally(() => process.exit(0))
  })
}
