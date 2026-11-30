import { join } from 'node:path'
import { clientIpOf, closeOnSignal, guardPage, isApi, publicRequest, startApiServer } from '@bangent/server'
import { createStaticFileHandler } from './static'

type FetchHandler = { fetch(request: Request): Response | Promise<Response> }

const clientDir = join(import.meta.dir, 'dist', 'client')
const serverEntry = join(import.meta.dir, 'dist', 'server', 'server.js')
const staticFile = createStaticFileHandler(clientDir)

const app = await import(serverEntry)
  .then((mod: { default: FetchHandler }) => mod.default)
  .catch((error: unknown) => {
    throw new Error(`Cannot load ${serverEntry}. Run \`bun run build\` first.`, { cause: error })
  })

const api = startApiServer()

const server = Bun.serve({
  port: Number(process.env.PORT ?? 3000),
  // Seconds. Bun's default of 10 closes an SSE stream before the 15 s heartbeat can keep it open.
  idleTimeout: 30,
  async fetch(incoming, bun): Promise<Response> {
    const request = publicRequest(incoming)
    const { pathname } = new URL(request.url)
    if (isApi(pathname)) {return api.app.fetch(request, { ip: clientIpOf(incoming, bun.requestIP(incoming)?.address) })}
    return (await staticFile(request, pathname)) ?? guardPage(request, api.auth) ?? app.fetch(request)
  },
})

process.stdout.write(`bangent web listening on ${server.url}\n`)
closeOnSignal(server, api)
