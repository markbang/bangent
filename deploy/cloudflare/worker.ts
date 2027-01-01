import { catalog, probeProvider } from '../../packages/agent/cloud'
import { Computer } from '../../packages/server/cloud/computer'
import type { Env } from '../../packages/server/cloud/env'
import web from '../../apps/web/dist/server/server.js'

export { RuntimeDO } from '../../packages/agent/cloud'
export { RelayDO } from '../../packages/relay/src'
export { WorkspaceDO } from '../../packages/server/cloud/workspace'

export class ComputerDO extends Computer {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env, catalog, probeProvider)
  }
}

type Bindings = Env & { COMPUTER: DurableObjectNamespace<ComputerDO> }
export default {
  async fetch(request: Request, env: Bindings) {
    const { pathname } = new URL(request.url)
    if (pathname === '/api/node/pair' || pathname === '/api/node/connect') {
      return env.RELAY.getByName('owner').fetch(request)
    }
    const response = await env.COMPUTER.getByName('owner').fetch(request)
    if (pathname.startsWith('/api/') || response.status !== 204) {
      return response
    }
    const page = await web.fetch(request)
    const html = new Response(page.body, page)
    html.headers.set('cache-control', 'private, no-store')
    html.headers.set('referrer-policy', 'no-referrer')
    html.headers.set('x-content-type-options', 'nosniff')
    html.headers.set('content-security-policy', "base-uri 'self'; frame-ancestors 'none'; object-src 'none'; form-action 'self'")
    return html
  },
} satisfies ExportedHandler<Bindings>
