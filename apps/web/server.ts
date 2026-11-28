import { join, normalize, sep } from 'node:path'
import { guardPage } from './server/auth/pages'
import { clientIpOf, publicRequest } from './server/forwarded'
import { closeOnSignal, isApi, startApiServer } from './server/main'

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

const api = await startApiServer()

const server = Bun.serve({
  port: Number(process.env.PORT ?? 3000),
  // Seconds. Bun's default of 10 closes an SSE stream before the 15 s heartbeat can keep it open.
  idleTimeout: 30,
  async fetch(incoming, bun): Promise<Response> {
    const request = publicRequest(incoming)
    const { pathname } = new URL(request.url)
    if (isApi(pathname)) return api.app.fetch(request, { ip: clientIpOf(incoming, bun.requestIP(incoming)?.address) })
    return (await staticFile(pathname)) ?? guardPage(request, api.auth) ?? app.fetch(request)
  },
})

console.log(`bangent web listening on ${server.url}`)
closeOnSignal(server, api)
