import { clientIpOf } from './forwarded'
import { closeOnSignal, isApi, startApiServer } from './main'

/** `/api` alone, on loopback: `bun dev` runs it beside Vite, which proxies `/api` here. Port `BANGENT_API_PORT`, default 3001. */
const port = Number(process.env.BANGENT_API_PORT ?? 3001)
if (!Number.isSafeInteger(port) || port <= 0 || port > 65_535) {throw new Error(`BANGENT_API_PORT must be a TCP port, got "${process.env.BANGENT_API_PORT}".`)}

const api = startApiServer()
const server = Bun.serve({
  port,
  hostname: '127.0.0.1',
  // Seconds. Long enough for SSE heartbeats and slow non-streaming requests such as extension installs.
  idleTimeout: 180,
  fetch(request, server) {
    if (isApi(new URL(request.url).pathname)) {return api.app.fetch(request, { ip: clientIpOf(request, server.requestIP(request)?.address) })}
    return Response.json({ error: { code: 'not-found', message: 'The dev API serves /api only; open the Vite URL for the UI.' } }, { status: 404 })
  },
})

process.stdout.write(`bangent api listening on ${server.url}\n`)
closeOnSignal(server, api)
