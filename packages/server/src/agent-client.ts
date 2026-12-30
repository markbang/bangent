import { answerReaderHeader, memoryPageHeader, memoryProjectHeader, richViewsHeader } from '@bangent/protocol'
import { ownerHeader } from '@bangent/internal/agent-link'
import { parse } from 'hono/utils/cookie'

/** Mirror the published Web locale choice, forwarding neither cookies nor a browser fingerprint. */
function replyLanguage(headers: Headers) {
  const preferred = parse(headers.get('cookie') ?? '', 'bangent_locale').bangent_locale
  if (preferred === 'zh' || preferred === 'en') {return preferred}
  const chinese = headers.get('accept-language')?.split(',').some(part => {
    const [tag, ...params] = part.split(';')
    return /^zh(?:[-_]|$)/i.test(tag.trim()) && params.every(p => !/^\s*q\s*=/i.test(p) || Number(p.split('=')[1]) > 0)
  })
  return chinese ? 'zh' : 'en'
}

/** Forward content, not browser credentials or client-supplied identity. Keep both bodies streaming. */
export function agentClient(origin: string, authorization: string, send: (request: Request) => Promise<Response> = fetch) {
  const base = new URL(origin)
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash || base.pathname !== '/') {throw new Error('BANGENT_AGENT_URL must be an HTTP(S) origin.')}
  return async (request: Request, owner?: string, memoryPage?: string) => {
    const url = new URL(base)
    const incoming = new URL(request.url)
    url.pathname = incoming.pathname
    url.search = incoming.search
    const headers = new Headers({ authorization, ...(owner && { [ownerHeader]: owner }), 'accept-encoding': 'identity' })
    const shared = /^\/api\/shared\/sessions\/[^/]+$/.test(incoming.pathname)
    if (request.method === 'GET' && (shared || (owner && /^\/api\/sessions\/[^/]+(?:\/(?:events|history))?$/.test(incoming.pathname)))) {
      headers.set('accept-language', replyLanguage(request.headers))
    }
    // Only the authenticated browser can authorize answer changes or open a withheld reply.
    if (owner && !request.headers.has('authorization') && /^\/api\/sessions\/[^/]+(?:\/(?:events|history|prompt|answer|original-reply))?$/.test(incoming.pathname)) {
      headers.set(answerReaderHeader, replyLanguage(request.headers))
      if (request.headers.get(richViewsHeader) === '1') {headers.set(richViewsHeader, '1')}
    }
    if (memoryPage) {
      headers.set(memoryPageHeader, memoryPage)
      const project = request.headers.get(memoryProjectHeader)
      if (project) {headers.set(memoryProjectHeader, project)}
    }
    // A GET can revalidate: the agent answers 304 when the browser already holds the body.
    const forwarded = request.method === 'GET' || request.method === 'HEAD'
      ? ['accept', 'content-type', 'content-length', 'last-event-id', 'upload-offset', 'if-none-match', 'if-modified-since']
      : ['accept', 'content-type', 'content-length', 'last-event-id', 'upload-offset']
    for (const name of forwarded) {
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
