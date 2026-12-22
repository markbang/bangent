import { afterEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AuthService } from '../../src/auth/auth';
import type { AuthOptions } from '../../src/auth/auth';
import { guardPage, safeNext } from '../../src/auth/pages'
import { AttachmentStore } from '../../../agent/src/attachments/attachment-store'
import { clientIpOf } from '../../src/forwarded'
import { SessionStore } from '../../../agent/src/sessions/session-store'
import { UsageStore } from '../../../agent/src/usage/usage-store'
import { idlePi, testApp } from '../helpers'
import { loginGenerationHeader } from '@bangent/protocol'
import { sessionHeaders } from './helpers'

const email = 'Owner@Example.test'
const password = 'correct horse battery'
const origin = 'http://localhost'

const closers: Array<() => void> = []
const dirs: Array<string> = []
afterEach(() => {
  for (const close of closers.splice(0).reverse()) {close()}
  for (const dir of dirs.splice(0)) {rmSync(dir, { recursive: true, force: true })}
})

function server(options: Omit<AuthOptions, 'path'> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'bangent-auth-'))
  dirs.push(dir)
  const path = join(dir, 'bangent.sqlite')
  const auth = new AuthService({ path, ...options })
  const sessions = new SessionStore({ path })
  const attachments = new AttachmentStore({ path, root: join(dir, 'attachments') })
  const usage = new UsageStore({ path })
  const pi = idlePi(join(dir, 'projects'), join(dir, 'agent'))
  closers.push(() => auth.close(), () => sessions.close(), () => attachments.close(), () => usage.close(), () => void pi.close())
  const app = testApp({ auth, pi, sessions, attachments, usage })
  const fetch = (path: string, init: RequestInit & { ip?: string } = {}) => app.fetch(new Request(`${origin}${path}`, init), { ip: init.ip ?? '203.0.113.7' })
  const json = (method: string, path: string, body: unknown, headers: Record<string, string> = {}, ip?: string) =>
    fetch(path, { method, headers: { 'content-type': 'application/json', origin, ...headers }, body: JSON.stringify(body), ...(ip && { ip }) })
  return { dir, path, auth, sessions, app, fetch, json }
}

type Server = ReturnType<typeof server>

const cookieOf = (response: Response, name: string) =>
  response.headers
    .getSetCookie()
    .find((line) => line.startsWith(`${name}=`))
    ?.split(';')[0]!
    .slice(name.length + 1)

const sessionOf = (response: Response) => ({
  sessionId: cookieOf(response, 'bangent_session')!,
  csrfToken: cookieOf(response, 'bangent_csrf')!,
  generation: response.headers.get(loginGenerationHeader)!,
})

async function setUp(s: Server) {
  const response = await s.json('POST', '/api/auth/setup', { email, password })
  expect(response.status).toBe(201)
  return { response, session: sessionOf(response) }
}

type Session = ReturnType<typeof sessionOf>

function as(s: Server, session: Session, path: string, init: RequestInit = {}) {
  const request = new Request(`${origin}${path}`, init)
  return s.app.fetch(new Request(request, { headers: sessionHeaders(request, session) }), { ip: '203.0.113.7' })
}

const body = async (response: Response) => ({ status: response.status, body: await response.json() })

const protectedRoutes: Array<[string, string]> = [
  ['GET', '/api/config'],
  ['GET', '/api/settings'],
  ['PUT', '/api/settings/providers/anthropic'],
  ['DELETE', '/api/settings/providers/anthropic'],
  ['PUT', '/api/settings/model'],
  ['GET', '/api/sessions'],
  ['POST', '/api/sessions'],
  ['GET', '/api/sessions/session-x'],
  ['GET', '/api/sessions/session-x/attachments/00000000-0000-0000-0000-000000000000'],
  ['GET', '/api/sessions/session-x/files?q=a'],
  ['GET', '/api/sessions/session-x/events'],
  ['POST', '/api/sessions/session-x/prompt'],
  ['POST', '/api/sessions/session-x/abort'],
  ['POST', '/api/sessions/session-x/ui/req-x'],
  ['POST', '/api/sessions/session-x/trust'],
  ['GET', '/api/projects'],
  ['POST', '/api/projects'],
  ['GET', '/api/auth/me'],
  ['POST', '/api/auth/logout'],
]

describe('fresh database', () => {
  test('setup is required, there is no account, health and auth state are public, every other route is 401', async () => {
    const s = server()
    expect(await body(await s.fetch('/api/auth/state'))).toEqual({ status: 200, body: { setupRequired: true } })
    expect(await body(await s.fetch('/api/health'))).toEqual({ status: 200, body: { ok: true } })
    expect(new Database(s.path, { readonly: true }).query('SELECT count(*) AS n FROM users').get()).toEqual({ n: 0 })
    const answers = await Promise.all(protectedRoutes.map(async ([method, path]) => [method, path, (await s.fetch(path, { method, headers: { origin } })).status]))
    expect(answers).toEqual(protectedRoutes.map(([method, path]) => [method, path, 401]))
    expect(await body(await s.fetch('/api/sessions'))).toEqual({ status: 401, body: { error: { code: 'unauthorized', message: 'Sign in to continue.' } } })
  })

  test('SSE answers 401 JSON before streaming', async () => {
    const s = server()
    const response = await s.fetch('/api/sessions/session-x/events', { headers: { accept: 'text/event-stream' } })
    expect(response.status).toBe(401)
    expect(response.headers.get('content-type')).toStartWith('application/json')
  })
})

describe('setup', () => {
  test('the first account made is the argon2id owner and is signed in; registration is then closed', async () => {
    const s = server()
    const response = await s.json('POST', '/api/auth/setup', { email, password })
    expect(await body(response.clone())).toEqual({ status: 201, body: { user: { email: 'owner@example.test' } } })
    expect(cookieOf(response, 'bangent_session')).toBeString()
    expect(s.auth.ownerId()).toStartWith('user-')
    expect(await body(await s.json('POST', '/api/auth/setup', { email: 'other@example.test', password }))).toEqual({
      status: 409,
      body: { error: { code: 'setup-complete', message: 'This server already has its account. Sign in instead.' } },
    })
    const db = new Database(s.path, { readonly: true })
    const users = db.query<{ email: string; password_hash: string }, []>('SELECT email, password_hash FROM users').all()
    expect(users).toHaveLength(1)
    expect(users[0].email).toBe('owner@example.test')
    expect(users[0].password_hash).toStartWith('$argon2id$')
    expect(users[0].password_hash).not.toContain(password)
    expect(await body(await s.fetch('/api/auth/state'))).toEqual({ status: 200, body: { setupRequired: false } })
  })

  test('a short password and a missing email are refused and leave registration open', async () => {
    const s = server()
    expect((await s.json('POST', '/api/auth/setup', { email, password: 'short' })).status).toBe(400)
    expect((await s.json('POST', '/api/auth/setup', { email: 'nobody', password })).status).toBe(400)
    expect((await s.json('POST', '/api/auth/setup', { email, password })).status).toBe(201)
  })

  test('two setups at once make one account', async () => {
    const s = server()
    const answers = await Promise.all(['a@example.test', 'b@example.test'].map((address) =>
      Promise.resolve(s.json('POST', '/api/auth/setup', { email: address, password }))))
    expect(answers.map((answer) => answer.status).sort((a, b) => a - b)).toEqual([201, 409])
    expect(new Database(s.path, { readonly: true }).query('SELECT count(*) AS n FROM users').get()).toEqual({ n: 1 })
  })

  test('setup from another origin is refused', async () => {
    const s = server()
    expect((await s.json('POST', '/api/auth/setup', { email, password }, { origin: 'https://evil.example' })).status).toBe(403)
    expect(s.auth.setupRequired()).toBe(true)
  })

  test('data made before the account belongs to the owner', async () => {
    const s = server()
    const raw = new Database(s.path)
    raw.run("INSERT INTO sessions (session_id, title, cwd, prompted, created_at, updated_at) VALUES ('session-legacy', 'Old chat', '/tmp', 1, 1, 1)")
    raw.close()
    const { session } = await setUp(s)
    const listed = await body(await as(s, session, '/api/sessions'))
    expect(listed).toEqual({
      status: 200,
      body: { sessions: [{ id: 'session-legacy', title: 'Old chat', project: '/tmp', hasMessages: true, running: false, updatedAt: 1 }], nextCursor: null, counts: { '/tmp': 1 }, archivedCount: 0 },
    })
    expect(statSync(s.path).mode & 0o777).toBe(0o600)
  })
})

describe('login', () => {
  test('wrong password and unknown account get the same 401; the limiter answers a generic 429; success clears it', async () => {
    let now = 1_000_000
    const s = server({ now: () => now })
    await setUp(s)
    const wrong = await body(await s.json('POST', '/api/auth/login', { email, password: 'not the password' }))
    const unknown = await body(await s.json('POST', '/api/auth/login', { email: 'nobody@example.test', password }))
    expect(wrong).toEqual({ status: 401, body: { error: { code: 'invalid-credentials', message: 'The email or password is incorrect.' } } })
    expect(unknown).toEqual(wrong)
    for (let i = 0; i < 3; i++) {await s.json('POST', '/api/auth/login', { email, password: 'still wrong' })}
    expect((await s.json('POST', '/api/auth/login', { email: ' OWNER@example.test ', password: 'fifth wrong' })).status).toBe(401)
    const limited = await body(await s.json('POST', '/api/auth/login', { email, password }))
    expect(limited).toEqual({ status: 429, body: { error: { code: 'rate-limited', message: 'Too many attempts. Try again later.' } } })
    now += 15 * 60 * 1000 + 1
    const ok = await s.json('POST', '/api/auth/login', { email, password })
    expect(ok.status).toBe(200)
    const cookies = ok.headers.getSetCookie()
    expect(cookies.find((c) => c.startsWith('bangent_session='))).toMatch(/; Max-Age=2592000; Path=\/; HttpOnly; Secure; SameSite=Lax$/)
    expect(cookies.find((c) => c.startsWith('bangent_csrf='))).toMatch(/; Max-Age=2592000; Path=\/; Secure; SameSite=Lax$/)
    expect(new Database(s.path, { readonly: true }).query('SELECT count(*) AS n FROM login_failures').get()).toEqual({ n: 0 })
  })

  test('20 failures from one IP limit every account from it, not other IPs', async () => {
    const s = server()
    await setUp(s)
    for (let i = 0; i < 20; i++) {await s.json('POST', '/api/auth/login', { email: `user${i}@example.test`, password: 'x' }, {}, '198.51.100.1')}
    expect((await s.json('POST', '/api/auth/login', { email, password }, {}, '198.51.100.1')).status).toBe(429)
    expect((await s.json('POST', '/api/auth/login', { email, password }, {}, '198.51.100.2')).status).toBe(200)
  }, 20_000)

  test('credentials in a query string, or from another origin, are refused', async () => {
    const s = server()
    await setUp(s)
    const query = `?email=${encodeURIComponent(email)}&password=${encodeURIComponent(password)}`
    expect(await body(await s.json('POST', `/api/auth/login${query}`, {}))).toEqual({
      status: 400,
      body: { error: { code: 'credentials-in-url', message: 'Send credentials in the JSON body; this route takes no query string.' } },
    })
    expect((await s.json('POST', '/api/auth/login', { email, password }, { origin: 'https://evil.example' })).status).toBe(403)
    expect((await s.fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) })).status).toBe(403)
  })
})

describe('sessions', () => {
  test('login rotates the session id; logout ends the old cookie at once', async () => {
    const s = server()
    const { session: setupSession } = await setUp(s)
    const login = await as(s, setupSession, '/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) })
    expect(login.status).toBe(200)
    const session = sessionOf(login)
    expect(session.generation === setupSession.generation).toBe(false)
    expect(session.sessionId === setupSession.sessionId).toBe(false)
    expect((await as(s, setupSession, '/api/sessions')).status).toBe(401)
    expect((await as(s, session, '/api/sessions')).status).toBe(200)
    const logout = await as(s, session, '/api/auth/logout', { method: 'POST' })
    expect(logout.status).toBe(200)
    expect(logout.headers.has('set-cookie')).toBe(false)
    expect((await as(s, session, '/api/sessions')).status).toBe(401)
  })

  test('Web logout revokes only the initiating login and cannot clear cookies on a late response', async () => {
    const s = server()
    const { session: original } = await setUp(s)
    const login = await s.json('POST', '/api/auth/login', { email, password })
    const other = sessionOf(login)
    const path = '/api/auth/logout/revoke'
    const request = new Request(origin + path, { method: 'POST' })
    const headers = sessionHeaders(request, other)
    headers.set('x-csrf-token', original.csrfToken)
    expect((await s.fetch(path, { method: 'POST', headers })).status).toBe(403)
    expect((await as(s, original, path, { method: 'POST', headers: { origin: 'https://other.invalid' } })).status).toBe(403)
    expect((await as(s, original, '/api/auth/me')).status).toBe(200)
    const logout = await as(s, original, path, { method: 'POST' })
    expect(await body(logout)).toEqual({ status: 200, body: { revoked: true } })
    expect(logout.headers.has('set-cookie')).toBe(false)
    expect((await as(s, original, '/api/auth/me')).status).toBe(401)
    expect((await as(s, original, path, { method: 'POST' })).status).toBe(401)
    expect((await as(s, other, '/api/auth/me')).status).toBe(200)
  })

  test('an idle session and an old one expire on the configured clock', async () => {
    let now = 5_000_000
    const s = server({ now: () => now, idleMs: 60 * 60 * 1000, absoluteMs: 3 * 60 * 60 * 1000 })
    const { session } = await setUp(s)
    now += 59 * 60 * 1000
    expect((await as(s, session, '/api/sessions')).status).toBe(200)
    now += 59 * 60 * 1000
    expect((await as(s, session, '/api/sessions')).status).toBe(200)
    now += 61 * 60 * 1000
    expect((await as(s, session, '/api/sessions')).status).toBe(401)

    const login = await s.json('POST', '/api/auth/login', { email, password })
    const fresh = sessionOf(login)
    for (let i = 0; i < 6; i++) {
      now += 30 * 60 * 1000
      expect((await as(s, fresh, '/api/sessions')).status).toBe(i < 5 ? 200 : 401)
    }
  })

  test('the default timeouts are 7 days idle and 30 days absolute, checked against stored timestamps', async () => {
    const s = server()
    const { session } = await setUp(s)
    const db = new Database(s.path)
    db.run(`UPDATE auth_sessions SET last_seen_at = ${Date.now() - 7 * 24 * 60 * 60 * 1000 + 60_000}`)
    expect((await as(s, session, '/api/sessions')).status).toBe(200)
    db.run(`UPDATE auth_sessions SET last_seen_at = ${Date.now() - 7 * 24 * 60 * 60 * 1000 - 1}`)
    expect((await as(s, session, '/api/sessions')).status).toBe(401)
    const login = await s.json('POST', '/api/auth/login', { email, password })
    const fresh = sessionOf(login)
    db.run(`UPDATE auth_sessions SET created_at = ${Date.now() - 30 * 24 * 60 * 60 * 1000 - 1}`)
    expect((await as(s, fresh, '/api/sessions')).status).toBe(401)
    db.close()
  })
})

describe('CSRF', () => {
  test('a state change needs this origin and the CSRF header matching its cookie', async () => {
    const s = server()
    const { session } = await setUp(s)
    const create = (headers: Record<string, string>) => {
      const request = new Request(`${origin}/api/sessions`, { method: 'POST' })
      const sent = sessionHeaders(request, session)
      for (const [name, value] of Object.entries(headers)) {
        if (value === '') {sent.delete(name)}
        else {sent.set(name, value)}
      }
      return s.app.fetch(new Request(request, { headers: sent }))
    }
    expect(await body(await create({ origin: 'https://evil.example' }))).toEqual({ status: 403, body: { error: { code: 'cross-origin', message: 'This request must come from a page of this site.' } } })
    expect((await create({ origin: '', referer: 'https://evil.example/page' })).status).toBe(403)
    expect((await create({ origin: '', referer: `${origin}/s/abc` })).status).toBe(201)
    expect(await body(await create({ 'x-csrf-token': '' }))).toEqual({ status: 403, body: { error: { code: 'csrf', message: 'The request is missing its CSRF token; reload the page and try again.' } } })
    expect((await create({ 'x-csrf-token': 'forged' })).status).toBe(403)
    expect((await create({})).status).toBe(201)
  })

  test('settings take no credential through the URL', async () => {
    const s = server()
    const { session } = await setUp(s)
    const response = await as(s, session, '/api/settings/providers/anthropic?apiKey=test-not-a-key', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{}' })
    expect(response.status).toBe(400)
    expect(await response.text()).not.toContain('test-not-a-key')
  })
})

describe('ownership', () => {
  test("another account's sessions are invisible to the owner, and its own cookie is refused", async () => {
    const s = server()
    const { session } = await setUp(s)
    const other = new Database(s.path)
    other.run("INSERT INTO users (user_id, email, password_hash, created_at) VALUES ('user-other', 'other@example.test', 'x', 9999999999999)")
    other.run("INSERT INTO sessions (session_id, user_id, title, cwd, created_at, updated_at) VALUES ('session-other', 'user-other', 'Theirs', '/tmp', 1, 1)")
    other.close()

    expect(await body(await as(s, session, '/api/sessions'))).toEqual({ status: 200, body: { sessions: [], nextCursor: null, counts: {}, archivedCount: 0 } })
    expect((await as(s, session, '/api/sessions/session-other')).status).toBe(404)
    expect((await as(s, session, '/api/sessions/session-other/events')).status).toBe(404)
    expect((await as(s, session, '/api/sessions/session-other/abort', { method: 'POST' })).status).toBe(404)
    expect((await as(s, session, '/api/sessions/session-other/prompt', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"text":"hi"}' })).status).toBe(404)

    const otherLogin = new Database(s.path)
    const forged = { sessionId: 'forged-session-of-other', csrfToken: 'c', generation: 'not-owner' }
    const hashed = new Bun.CryptoHasher('sha256').update(forged.sessionId).digest('hex')
    otherLogin.run(`INSERT INTO auth_sessions (session_hash, user_id, csrf_token, created_at, last_seen_at) VALUES ('${hashed}', 'user-other', 'c', ${Date.now()}, ${Date.now()})`)
    otherLogin.close()
    expect(await body(await as(s, forged, '/api/sessions/session-other/abort', { method: 'POST' }))).toEqual({
      status: 403,
      body: { error: { code: 'not-owner', message: 'This server serves its owner account only.' } },
    })
    expect((await s.fetch('/api/sessions/session-other/events')).status).toBe(401)
  })
})

const where = (response: Response | undefined) => (response ? `${response.status} ${response.headers.get('location')}` : 'serve')

describe('pages', () => {
  test('setup first, then login with a same-origin next, then the app', async () => {
    const s = server()
    const page = (path: string, cookie?: string) => guardPage(new Request(`${origin}${path}`, cookie ? { headers: { cookie } } : {}), s.auth)
    expect(['/', '/settings', '/s/session-1', '/login', '/setup'].map((path) => where(page(path)))).toEqual(['302 /setup', '302 /setup', '302 /setup', '302 /setup', 'serve'])
    const { session } = await setUp(s)
    expect(['/', '/settings', '/s/session-1?x=1', '/setup', '/login'].map((path) => where(page(path)))).toEqual([
      '302 /login?next=%2F',
      '302 /login?next=%2Fsettings',
      'serve',
      '302 /login',
      'serve',
    ])
    const cookie = `bangent_session=${session.sessionId}`
    expect(where(page('/login?reauth=1', cookie))).toBe('serve')
    expect(where(page('/login?reauth=1'))).toBe('serve')
    expect(['/', '/settings', '/login', '/login?next=/settings', '/setup'].map((path) => where(page(path, cookie)))).toEqual(['serve', 'serve', '302 /', '302 /settings', '302 /'])
  })

  test('next is only ever a path on this origin', () => {
    expect(['/s/a', '//evil.example', String.raw`/\evil.example`, 'https://evil.example', '/login', undefined].map(safeNext)).toEqual(['/s/a', '/', '/', '/', '/', '/'])
  })
})

describe('client IP', () => {
  test('X-Forwarded-For counts only behind a private proxy, and only its last entry', () => {
    const request = new Request(origin, { headers: { 'x-forwarded-for': '1.1.1.1, 203.0.113.9' } })
    expect(clientIpOf(request, '172.18.0.2')).toBe('203.0.113.9')
    expect(clientIpOf(request, '198.51.100.4')).toBe('198.51.100.4')
    expect(clientIpOf(new Request(origin), '::ffff:127.0.0.1')).toBe('127.0.0.1')
    expect(clientIpOf(new Request(origin, { headers: { 'x-forwarded-for': 'not-an-ip' } }), '127.0.0.1')).toBe('127.0.0.1')
  })
})
