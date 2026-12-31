import { isSessionPage } from '@bangent/protocol'
import type { AuthService } from './auth'
import { sessionCookie } from './http'

export const loginPath = '/login'
export const setupPath = '/setup'

/** `next` only when it is a path on this origin, and not the login or setup page itself. */
export function safeNext(next: string | null | undefined): string {
  if (typeof next !== 'string' || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) {return '/'}
  for (const char of next) {
    const code = char.charCodeAt(0)
    if (code < 32 || code === 127) {return '/'}
  }
  const path = next.split(/[?#]/)[0]
  return path === loginPath || path === setupPath ? '/' : next
}

function cookieOf(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const at = part.indexOf('=')
    if (at !== -1 && part.slice(0, at).trim() === name) {return part.slice(at + 1).trim()}
  }
  return undefined
}

const redirect = (location: string) => new Response(null, { status: 302, headers: { location, 'cache-control': 'no-store' } })

/**
 * Decides a page request before any app HTML is rendered: `/setup` until the account exists, `/login?next=` without a live
 * session, and the app otherwise. Explicit reauthentication always serves the login page. Undefined means serve the page.
 */
export function guardPage(request: Request, auth: Pick<AuthService, 'authenticate' | 'setupRequired' | 'ownerId'>, projectEntry?: (request: Request, search: string) => Response | undefined): Response | undefined {
  const url = new URL(request.url)
  const page = url.pathname
  const navigation = request.method === 'GET' || request.method === 'HEAD'
  if (auth.setupRequired()) {
    if (page === setupPath) {return undefined}
    return navigation ? redirect(setupPath) : Response.json({ error: { code: 'unauthorized', message: 'Finish setup first.' } }, { status: 401 })
  }
  if (page === loginPath && navigation && url.searchParams.get('reauth') === '1') {return undefined}
  const signedIn = auth.authenticate(cookieOf(request, sessionCookie))
  const owner = signedIn !== undefined && signedIn.user.id === auth.ownerId()
  if (owner) {signedIn.touch()}
  if (page === setupPath) {return redirect(owner ? '/' : loginPath)}
  if (page === loginPath) {return owner ? redirect(safeNext(url.searchParams.get('next'))) : undefined}
  if (owner || (navigation && isSessionPage(page))) {return undefined}
  if (!navigation) {return Response.json({ error: { code: 'unauthorized', message: 'Sign in to continue.' } }, { status: 401 })}
  const next = safeNext(page + url.search)
  // A redirect discards the original history state before the login page can inspect it.
  if (request.method === 'GET' && page === '/' && next !== '/' && url.searchParams.has('project')) {
    const entry = projectEntry?.(request, url.search)
    if (entry) {return entry}
  }
  return redirect(`${loginPath}?next=${encodeURIComponent(next)}`)
}
