import { join } from 'node:path'
import { clientIpOf, closeOnSignal, guardPage, isApi, publicRequest, startApiServer } from '@bangent/server'
import type web from './src/server'
import { createStaticFileHandler } from './static'

const clientDir = join(import.meta.dir, 'dist', 'client')
const serverEntry = join(import.meta.dir, 'dist', 'server', 'server.js')
const staticFile = createStaticFileHandler(clientDir)

const app = await import(serverEntry)
  .then((mod: { default: typeof web }) => mod.default)
  .catch((error: unknown) => {
    throw new Error(`Cannot load ${serverEntry}. Run \`bun run build\` first.`, { cause: error })
  })

const rawPort = process.env.PORT
const port = Number(rawPort ?? 3000)
if (!Number.isSafeInteger(port) || port <= 0 || port > 65_535) {throw new Error(`PORT must be a TCP port, got "${rawPort}".`)}

const api = startApiServer()

const server = Bun.serve({
  ...(process.env.BANGENT_WEB_LOOPBACK === '1' && { hostname: '127.0.0.1' }),
  port,
  // Seconds. Long enough for SSE heartbeats and slow non-streaming requests such as extension installs.
  idleTimeout: 180,
  async fetch(incoming, bun): Promise<Response> {
    const request = publicRequest(incoming)
    const { pathname } = new URL(request.url)
    if (isApi(pathname)) {return api.app.fetch(request, { ip: clientIpOf(incoming, bun.requestIP(incoming)?.address) })}
    return (await staticFile(request, pathname)) ?? guardPage(request, api.auth, app.projectEntry) ?? app.fetch(request)
  },
})

process.stdout.write(`bangent web listening on ${server.url}\n`)
closeOnSignal(server, api)
