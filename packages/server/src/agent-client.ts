import { ownerHeader } from '@bangent/internal/agent-link'

/** Forward content, not browser credentials or client-supplied identity. Keep both bodies streaming. */
export function agentClient(origin: string, authorization: string, send: (request: Request) => Promise<Response> = fetch) {
  const base = new URL(origin)
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash || base.pathname !== '/') {throw new Error('BANGENT_AGENT_URL must be an HTTP(S) origin.')}
  return async (request: Request, owner?: string) => {
    const url = new URL(base)
    const incoming = new URL(request.url)
    url.pathname = incoming.pathname
    url.search = incoming.search
    const headers = new Headers({ authorization, ...(owner && { [ownerHeader]: owner }), 'accept-encoding': 'identity' })
    for (const name of ['accept', 'content-type', 'content-length', 'last-event-id', 'upload-offset']) {
      const value = request.headers.get(name)
      if (value !== null) {headers.set(name, value)}
    }
    try {
      return await send(new Request(url, { method: request.method, headers, body: request.body, signal: request.signal, redirect: 'error' }))
    } catch {
      return Response.json({ error: { code: 'pi-unavailable', message: 'The agent is unavailable. Try again when it is running.' } }, { status: 503 })
    }
  }
}
