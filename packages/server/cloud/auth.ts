import { paths, sessionCookie } from '@bangent/protocol'
import { ApiError, assertNoQuery, readJson } from '@bangent/internal/http'
import { getCookie } from 'hono/cookie'
import type { Hono, MiddlewareHandler } from 'hono'
import { currentSession, issueCookies, loginChanged, requireOwner } from '../src/auth/http'
import type { AuthEnv } from '../src/auth/http'
import { guardPage } from '../src/auth/pages'
import type { Env } from './env'
import { accepts, claim, deployment, enroll, sessionKey, setupComplete } from './owner'

const lifetime = 30 * 24 * 3600
const idle = 7 * 24 * 3_600_000
const token = () => crypto.getRandomValues(new Uint8Array(32)).toBase64({ alphabet: 'base64url', omitPadding: true })

export function loginRoutes(app: Hono<AuthEnv>, env: Env, sql: SqlStorage, platform: WeakSet<Request>) {
  const account = deployment(sql, env)
  const sessions = new WeakMap<Request, string>()
  app.get(paths.health, (c) => c.json({ ok: !!account.owner }, account.owner ? 200 : 503))
  const authorize: MiddlewareHandler<AuthEnv> = async (c, next) => {
    c.header('cache-control', 'private, no-store')
    const { owner } = account
    if (!owner && !account.setupToken) {
      return c.text('Owner unavailable. Check the Worker secrets for this deployment.', 503)
    }
    const user = { id: 'owner', email: owner?.email ?? '' }
    // Only the Computer's in-process dispatch can mark a Request. No public header or bearer.
    if (owner && platform.delete(c.req.raw)) {
      c.set('user', user)
      return next()
    }
    const login = getCookie(c, sessionCookie)
    const hash = owner && login && login.length <= 128 ? await sessionKey(owner, login) : undefined
    if (hash) {
      sessions.set(c.req.raw, hash)
    }
    const auth = {
      owner: () => user,
      ownerId: () => user.id,
      setupRequired: () => !owner,
      authenticate(raw?: string) {
        if (!hash || raw !== login) {
          return
        }
        const now = Date.now()
        const row = sql
          .exec<{
            csrf: string
            generation: string
            seen: number
          }>('SELECT * FROM logins WHERE key=? AND expires>? AND seen>?', hash, now, now - idle)
          .toArray()[0]
        if (!row) {
          return
        }
        return {
          user,
          csrfToken: row.csrf,
          generation: row.generation,
          touch: () => {
            if (now - row.seen > 60_000) {
              sql.exec('UPDATE logins SET seen=? WHERE key=?', now, hash)
            }
          },
        }
      },
    }
    if (!c.req.path.startsWith('/api/')) {
      return guardPage(c.req.raw, auth) ?? c.body(null, 204)
    }
    return requireOwner(auth)(c, next)
  }
  app.use('*', authorize)
  app.get(paths.me, (c) => c.json({ user: { email: c.get('user').email } }))
  app.get(paths.authState, (c) =>
    c.json(account.owner ? { setupRequired: false } : { setupRequired: true, setupTokenRequired: true }),
  )
  app.on('POST', [paths.setup, paths.login], async (c) => {
    assertNoQuery(c)
    const setup = c.req.path === paths.setup
    const { owner: existing, setupToken } = account
    if (setup && existing) {
      throw setupComplete()
    }
    if (!existing && (!setup || !setupToken)) {
      throw new ApiError(401, 'unauthorized', 'Finish setup first.')
    }
    const { email, password, setupToken: input } = await readJson(
      c,
      'Sign-in credentials',
      setup ? 'invalid-setup' : 'invalid-credentials',
      4096,
    )
    const ip = c.req.header('cf-connecting-ip') ?? 'local'
    const now = Date.now()
    sql.exec('DELETE FROM failures WHERE since<?', now - 15 * 60_000)
    if (sql.exec<{ n: number }>('SELECT n FROM failures WHERE ip=?', ip).toArray()[0]?.n >= 10) {
      throw new ApiError(429, 'rate-limited', 'Try again later.')
    }
    // Reserve the attempt before asynchronous verification, including concurrent requests.
    sql.exec('INSERT INTO failures VALUES(?,1,?) ON CONFLICT(ip) DO UPDATE SET n=n+1', ip, now)
    const owner = existing ?? await enroll(setupToken, input, email, password)
    if (existing && !(await accepts(existing, email, password))) {
      throw new ApiError(401, 'invalid-credentials', 'The email or password is incorrect.')
    }
    const sessionId = token()
    const hash = await sessionKey(owner, sessionId)
    const previous = sessions.get(c.req.raw)
    if (currentSession(c) && previous && !sql.exec('SELECT 1 FROM logins WHERE key=?', previous).toArray().length) {
      return loginChanged(c)
    }
    if (!existing && 'digest' in owner) {
      claim(sql, owner)
      account.owner = owner
      delete account.setupToken
    }
    const user = { id: 'owner', email: owner.email }
    const session = { user, sessionId, csrfToken: token(), generation: token(), maxAgeSeconds: lifetime }
    sql.exec('DELETE FROM logins WHERE expires<=? OR seen<=? OR key=?', now, now - idle, previous ?? '')
    sql.exec('DELETE FROM failures WHERE ip=?', ip)
    sql.exec('INSERT INTO logins VALUES(?,?,?,?,?)', hash, session.csrfToken, session.generation, now, now + lifetime * 1000)
    issueCookies(c, session)
    return c.json({ user: { email: owner.email } }, setup ? 201 : 200)
  })
  app.on('POST', [paths.logout, paths.revokeLogin], (c) => {
    sql.exec('DELETE FROM logins WHERE key=?', sessions.get(c.req.raw) ?? '')
    return c.json(c.req.path === paths.logout ? { ok: true } : { revoked: true })
  })
  return (request: Request) => {
    const binding = sessions.get(request)
    const now = Date.now()
    return binding &&
      sql.exec('SELECT 1 FROM logins WHERE key=? AND expires>? AND seen>?', binding, now, now - idle).toArray().length
      ? binding
      : undefined
  }
}
