import { paths } from '@bangent/protocol'
import { Hono } from 'hono'
import { compress } from 'hono/compress'
import { ApiError, assertNoQuery, finishRoutes, readJson } from '@bangent/internal/http'
import type { PlatformAccess } from '@bangent/internal/platform-access'
import type { AuthService } from './auth/auth'
import { clearCookies, clientIp, currentSession, issueCookies, requireOwner } from './auth/http';
import type { AuthEnv } from './auth/http';

export type ChatAppOptions = {
  auth: AuthService
  access: PlatformAccess
  agent: (request: Request, owner?: string) => Promise<Response>
}

export function createChatApp({ auth, access, agent }: ChatAppOptions) {
  const app = new Hono<AuthEnv>()
  // A transcript snapshot leaves here compressed; the session stream carries `no-transform` and passes through untouched.
  app.use(compress())
  app.get('/api/shared/sessions/:id', (c) => agent(c.req.raw))
  app.use('*', requireOwner(auth, access))
  app.get(paths.health, (c) => c.json({ ok: true }))

  app.get(paths.authState, (c) => c.json({ setupRequired: auth.setupRequired() }))

  app.post(paths.setup, async (c) => {
    assertNoQuery(c)
    const { email, password } = await readJson(c, '{ "email": string, "password": string }', 'invalid-setup')
    const result = await auth.setup({ email, password })
    if (!result.ok) {
      if (result.reason === 'complete') {throw new ApiError(409, 'setup-complete', 'This server already has its account. Sign in instead.')}
      if (result.reason === 'invalid-email') {throw new ApiError(400, 'invalid-setup', 'Enter an email address.')}
      throw new ApiError(400, 'invalid-setup', 'Use a password of at least 8 characters.')
    }
    issueCookies(c, result.session)
    return c.json({ user: { email: result.session.user.email } }, 201)
  })

  app.post(paths.login, async (c) => {
    assertNoQuery(c)
    const { email, password } = await readJson(c, '{ "email": string, "password": string }', 'invalid-credentials')
    const previous = currentSession(c)
    const result = await auth.login({ email, password, ip: clientIp(c), ...(previous !== undefined && { previous }) })
    if (!result.ok) {
      if (result.reason === 'limited') {throw new ApiError(429, 'rate-limited', 'Too many attempts. Try again later.')}
      throw new ApiError(401, 'invalid-credentials', 'The email or password is incorrect.')
    }
    issueCookies(c, result.session)
    return c.json({ user: { email: result.session.user.email } })
  })

  app.post(paths.logout, (c) => {
    const session = currentSession(c)
    if (session !== undefined) {auth.logout(session)}
    clearCookies(c)
    return c.json({ ok: true })
  })

  app.get(paths.me, (c) => c.json({ user: { email: c.get('user').email } }))

  app.all('/api/*', (c) => agent(c.req.raw, c.get('user').id))
  finishRoutes(app)
  return app
}
