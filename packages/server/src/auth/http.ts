import { csrfCookie, csrfHeader, sessionCookie } from '@bangent/protocol'
import type { Context, MiddlewareHandler } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import type { AuthService, AuthUser, IssuedSession } from './auth'

import type { PlatformAccess } from '@bangent/internal/platform-access'

export { csrfCookie, csrfHeader, sessionCookie }

/** What the Bun server passes to `app.fetch` beside the request. */
export type ApiBindings = { ip?: string }

export type AuthEnv = { Bindings: ApiBindings; Variables: { user: AuthUser } }

const stateChanging = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/** The only `/api` routes served without a signed-in owner. */
const publicRoutes = new Set(['GET /api/health', 'GET /api/auth/state', 'POST /api/auth/login', 'POST /api/auth/setup'])

export const clientIp = (c: Context<AuthEnv>) => c.env?.ip ?? 'unknown'

const deny = (c: Context, status: 401 | 403, code: string, message: string) => c.json({ error: { code, message } }, status)

export const unauthorized = (c: Context) => deny(c, 401, 'unauthorized', 'Sign in to continue.')

/** The request comes from a page of this origin: `Origin`, else `Referer`, equals the URL the server was asked for. */
export function sameOrigin(request: Request): boolean {
  const expected = new URL(request.url).origin
  const origin = request.headers.get('origin')
  if (origin !== null) {return origin === expected}
  const referer = request.headers.get('referer')
  if (referer === null) {return false}
  try {
    return new URL(referer).origin === expected
  } catch {
    return false
  }
}

const cookieBase = { path: '/', secure: true, sameSite: 'Lax' } as const

export function issueCookies(c: Context, session: IssuedSession): void {
  setCookie(c, sessionCookie, session.sessionId, { ...cookieBase, httpOnly: true, maxAge: session.maxAgeSeconds })
  setCookie(c, csrfCookie, session.csrfToken, { ...cookieBase, maxAge: session.maxAgeSeconds })
}

export function clearCookies(c: Context): void {
  deleteCookie(c, sessionCookie, { ...cookieBase, httpOnly: true })
  deleteCookie(c, csrfCookie, cookieBase)
}

/**
 * Every `/api` request: a state-changing one must come from this origin; outside the public routes the session cookie must
 * name a live session of the owner, and a state-changing request must carry the session's CSRF token in both the
 * `bangent_csrf` cookie and the `x-csrf-token` header.
 */
export function requireOwner(auth: AuthService, access?: PlatformAccess): MiddlewareHandler<AuthEnv> {
  return async (c, next) => {
    const authorization = c.req.header('authorization')
    if (authorization !== undefined) {
      const key = /^Bearer ([^\s]+)$/i.exec(authorization)?.[1]
      const owner = key && access?.allows(key, c.req.method, c.req.path) && auth.owner()
      if (!owner) {return unauthorized(c)}
      c.set('user', owner)
      return next()
    }
    const changing = stateChanging.has(c.req.method)
    if (changing && !sameOrigin(c.req.raw)) {return deny(c, 403, 'cross-origin', 'This request must come from a page of this site.')}
    if (publicRoutes.has(`${c.req.method} ${c.req.path}`)) {return next()}
    const signedIn = auth.authenticate(getCookie(c, sessionCookie))
    if (!signedIn) {return unauthorized(c)}
    if (signedIn.user.id !== auth.ownerId()) {return deny(c, 403, 'not-owner', 'This server serves its owner account only.')}
    if (changing) {
      const header = c.req.header(csrfHeader)
      if (header === undefined || header !== getCookie(c, csrfCookie) || header !== signedIn.csrfToken) {
        return deny(c, 403, 'csrf', 'The request is missing its CSRF token; reload the page and try again.')
      }
    }
    c.set('user', signedIn.user)
    return next()
  }
}

export const currentSession = (c: Context) => getCookie(c, sessionCookie)
