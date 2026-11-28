import { AuthService, type AuthOptions, type IssuedSession } from '../../server/auth/auth'
import { csrfCookie, csrfHeader, sessionCookie } from '../../server/auth/http'

export const ownerEmail = 'owner@example.test'
export const ownerPassword = 'test-owner-password-1'

export type TestOwner = { auth: AuthService; userId: string; session: IssuedSession }

/** An `AuthService` whose account is set up and signed in once. */
export async function testOwner(options: AuthOptions = {}): Promise<TestOwner> {
  const auth = new AuthService({ path: ':memory:', ...options })
  const token = auth.rotateSetupToken()
  if (token === undefined) throw new Error('testOwner: the database already has an account')
  const result = await auth.setup({ token, email: ownerEmail, password: ownerPassword, ip: 'test' })
  if (!result.ok) throw new Error(`testOwner: setup failed (${result.reason})`)
  return { auth, userId: result.session.user.id, session: result.session }
}

/** The headers a same-origin page with this session sends: its cookies, the CSRF header and its Origin. */
export function sessionHeaders(request: Request, session: Pick<IssuedSession, 'sessionId' | 'csrfToken'>): Headers {
  const headers = new Headers(request.headers)
  const cookies = [`${sessionCookie}=${session.sessionId}`, `${csrfCookie}=${session.csrfToken}`]
  headers.set('cookie', [headers.get('cookie'), ...cookies].filter(Boolean).join('; '))
  headers.set(csrfHeader, session.csrfToken)
  if (!headers.has('origin')) headers.set('origin', new URL(request.url).origin)
  return headers
}

/** `app` as the signed-in owner's browser calls it. */
export function signedIn<T extends { fetch(request: Request, env?: object): Response | Promise<Response> }>(app: T, session: Pick<IssuedSession, 'sessionId' | 'csrfToken'>) {
  return {
    fetch(request: Request): Promise<Response> {
      const init: RequestInit & { duplex?: 'half' } = { headers: sessionHeaders(request, session), method: request.method, signal: request.signal }
      if (request.body !== null) Object.assign(init, { body: request.body, duplex: 'half' })
      return Promise.resolve(app.fetch(new Request(request.url, init)))
    },
  }
}
