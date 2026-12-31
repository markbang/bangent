import { csrfCookie, csrfHeader, loginConflictHeader, loginGenerationHeader, paths, sessionCookie } from '@bangent/protocol'
import type { Context, MiddlewareHandler } from 'hono'
import { getCookie, setCookie } from 'hono/cookie'
import type { AuthService, AuthUser, IssuedSession } from './auth'

import type { PlatformAccess } from '@bangent/internal/platform-access'

export { csrfCookie, csrfHeader, sessionCookie }

/** What the Bun server passes to `app.fetch` beside the request. */
export type ApiBindings = { ip?: string }

export type AuthEnv = { Bindings: ApiBindings; Variables: { user: AuthUser; login?: string } }

const stateChanging = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

const signInRoutes = new Set([`POST ${paths.login}`, `POST ${paths.setup}`])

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
  c.header(loginGenerationHeader, session.generation)
  setCookie(c, sessionCookie, session.sessionId, { ...cookieBase, httpOnly: true, maxAge: session.maxAgeSeconds })
  setCookie(c, csrfCookie, session.csrfToken, { ...cookieBase, maxAge: session.maxAgeSeconds })
}

export function loginChanged(c: Context) {
  c.header('cache-control', 'no-store')
  c.header(loginConflictHeader, '1')
  return c.json({ error: { code: 'login-changed', message: 'Login changed or client out of date. Update or reload the app and sign in again.' } }, 409)
}

/** A cookie write must belong to the same login as the initiating client, even when replacing that login. */
export function requireOwner(auth: Pick<AuthService, 'authenticate' | 'owner' | 'ownerId'>, access?: PlatformAccess): MiddlewareHandler<AuthEnv> {
  return async (c, next) => {
    if (c.req.path.startsWith('/api/auth/')) {c.header('cache-control', 'no-store')}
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
    if (c.req.method === 'GET' && (c.req.path === paths.health || c.req.path === paths.authState)) {return next()}
    const signingIn = signInRoutes.has(`${c.req.method} ${c.req.path}`)
    const generation = c.req.header(loginGenerationHeader)
    const login = getCookie(c, sessionCookie)
    const signedIn = auth.authenticate(login)
    if (!signedIn) {
      if (signingIn && generation === undefined) {return next()}
      return unauthorized(c)
    }
    if (signedIn.user.id !== auth.ownerId()) {return deny(c, 403, 'not-owner', 'This server serves its owner account only.')}
    const header = c.req.header(csrfHeader)
    const validCsrf = header === signedIn.csrfToken && header === getCookie(c, csrfCookie)
    if (changing) {
      if (generation !== signedIn.generation) {return loginChanged(c)}
      if (!validCsrf) {
        return deny(c, 403, 'csrf', 'The request is missing its CSRF token; reload the page and try again.')
      }
    } else if (c.req.method === 'GET' && (c.req.path === paths.me || c.req.path === paths.workbench || /^\/api\/sessions\/[^/]+\/follow-ups$/.test(c.req.path) ||
      /^\/api\/projects\/[^/]+\/(?:memory|default-count)$/.test(c.req.path))) {
      if ((header !== undefined && !validCsrf) || (generation !== undefined && generation !== signedIn.generation)) {return loginChanged(c)}
      if (c.req.path === paths.me) {c.header(loginGenerationHeader, signedIn.generation)}
    }
    if (!signingIn) {signedIn.touch()}
    c.set('user', signedIn.user)
    c.set('login', login)
    return next()
  }
}

export const currentSession = (c: Context<AuthEnv>) => c.get('login')
