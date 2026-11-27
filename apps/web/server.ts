import { join, normalize, sep } from 'node:path'
import { createChatApp } from './server/app'
import { createFakePiProvider } from './server/chat/fake-pi'
import { RunStore } from './server/chat/run-store'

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

// Spike 3 only: the fake provider stands in until the E2B sandbox provider replaces it.
const chatApp = createChatApp({ provider: createFakePiProvider(), store: new RunStore() })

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
