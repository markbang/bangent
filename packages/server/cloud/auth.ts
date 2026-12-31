import { constantTimeEqual, paths, sessionCookie } from '@bangent/protocol'
import { ApiError, assertNoQuery, readJson } from '@bangent/internal/http'
import { getCookie } from 'hono/cookie'
import type { Hono, MiddlewareHandler } from 'hono'
import { currentSession, issueCookies, loginChanged, requireOwner } from '../src/auth/http'
import type { AuthEnv } from '../src/auth/http'
import { guardPage } from '../src/auth/pages'
import type { Env } from './env'

const encode = new TextEncoder()
const lifetime = 30 * 24 * 3600
const idle = 7 * 24 * 3_600_000
const token = () => crypto.getRandomValues(new Uint8Array(32)).toBase64({ alphabet: 'base64url', omitPadding: true })

export function loginRoutes(app: Hono<AuthEnv>, env: Env, sql: SqlStorage) {
  const email = env.BANGENT_OWNER_EMAIL?.trim().toLowerCase()
  const password = env.BANGENT_OWNER_PASSWORD
  const user = { id: 'owner', email: email ?? '' }
  const configured = !!email && email.includes('@') && !!password && password.length >= 16
  // A deployment secret change also invalidates every previously issued cookie.
  async function key(id: string) {
    const secret = await crypto.subtle.importKey('raw', encode.encode(password), { name: 'HMAC', hash: 'SHA-256' }, false, [
      'sign',
    ])
    return new Uint8Array(await crypto.subtle.sign('HMAC', secret, encode.encode(`${email}:${id}`))).toHex()
  }
  const sessions = new WeakMap<Request, string>()
  app.get(paths.health, (c) => c.json({ ok: configured }, configured ? 200 : 503))
  const authorize: MiddlewareHandler<AuthEnv> = async (c, next) => {
    c.header('cache-control', 'private, no-store')
    if (!configured) {
      return c.text(
        'Set BANGENT_OWNER_EMAIL and BANGENT_OWNER_PASSWORD (16+ characters) in Worker Secrets before opening Bangent.',
        503,
      )
    }
    const login = getCookie(c, sessionCookie)
    const hash = login && login.length <= 128 ? await key(login) : undefined
    if (hash) {
      sessions.set(c.req.raw, hash)
    }
    const auth = {
      owner: () => user,
      ownerId: () => user.id,
      setupRequired: () => false,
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
  app.get(paths.me, (c) => c.json({ user: { email } }))
  app.get(paths.authState, (c) => c.json({ setupRequired: false }))
  app.post(paths.setup, () => {
    throw new ApiError(409, 'setup-complete', 'The owner is provisioned by the deployment.')
  })
  app.post(paths.login, async (c) => {
    assertNoQuery(c)
    const { email: input, password: attempt } = await readJson(c, 'Email and password', 'invalid-credentials', 4096)
    const ip = c.req.header('cf-connecting-ip') ?? 'local'
    const now = Date.now()
    sql.exec('DELETE FROM failures WHERE since<?', now - 15 * 60_000)
    if (sql.exec<{ n: number }>('SELECT n FROM failures WHERE ip=?', ip).toArray()[0]?.n >= 10) {
      throw new ApiError(429, 'rate-limited', 'Try again later.')
    }
    if (
      typeof input !== 'string' ||
      input.trim().toLowerCase() !== email ||
      typeof attempt !== 'string' ||
      !constantTimeEqual(encode.encode(password), encode.encode(attempt))
    ) {
      sql.exec('INSERT INTO failures VALUES(?,1,?) ON CONFLICT(ip) DO UPDATE SET n=n+1', ip, now)
      throw new ApiError(401, 'invalid-credentials', 'The email or password is incorrect.')
    }
    const sessionId = token()
    const hash = await key(sessionId)
    const previous = sessions.get(c.req.raw)
    if (currentSession(c) && previous && !sql.exec('SELECT 1 FROM logins WHERE key=?', previous).toArray().length) {
      return loginChanged(c)
    }
    const session = { user, sessionId, csrfToken: token(), generation: token(), maxAgeSeconds: lifetime }
    sql.exec('DELETE FROM logins WHERE expires<=? OR seen<=? OR key=?', now, now - idle, previous ?? '')
    sql.exec('DELETE FROM failures WHERE ip=?', ip)
    sql.exec('INSERT INTO logins VALUES(?,?,?,?,?)', hash, session.csrfToken, session.generation, now, now + lifetime * 1000)
    issueCookies(c, session)
    return c.json({ user: { email } })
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
