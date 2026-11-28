import { afterEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createChatApp } from '../../server/app'
import { AuthService, type AuthOptions } from '../../server/auth/auth'
import { guardPage, safeNext } from '../../server/auth/pages'
import { createFakePiProvider } from '../../server/chat/fake-pi'
import { RunStore } from '../../server/chat/run-store'
import { clientIpOf } from '../../server/forwarded'
import { createSessionPiProvider } from '../../server/pi'
import { SessionStore } from '../../server/sessions/session-store'
import { OwnerSettingsStore } from '../../server/settings/owner-store'
import { sessionHeaders } from './helpers'

const email = 'Owner@Example.test'
const password = 'correct horse battery'
const origin = 'http://localhost'

const closers: (() => void)[] = []
const dirs: string[] = []
afterEach(() => {
  for (const close of closers.splice(0).reverse()) close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function server(options: Omit<AuthOptions, 'path'> = {}, { legacySettings }: { legacySettings?: object } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'bangent-auth-'))
  dirs.push(dir)
  const path = join(dir, 'bangent.sqlite')
  const legacyPath = join(dir, 'settings.json')
  if (legacySettings) writeFileSync(legacyPath, JSON.stringify(legacySettings), { mode: 0o600 })
  const settings = new OwnerSettingsStore({ path, legacyPath })
  const auth = new AuthService({ path, ...options, onOwnerCreated: (db, userId) => settings.claim(db, userId) })
  const store = new RunStore({ path })
  const sessions = new SessionStore({ path })
  closers.push(() => settings.close(), () => auth.close(), () => store.close(), () => sessions.close())
  const app = createChatApp({ auth, provider: createFakePiProvider({ delayMs: 1 }), store, sessions })
  const fetch = (path: string, init: RequestInit & { ip?: string } = {}) => app.fetch(new Request(`${origin}${path}`, init), { ip: init.ip ?? '203.0.113.7' })
  const json = (method: string, path: string, body: unknown, headers: Record<string, string> = {}, ip?: string) =>
    fetch(path, { method, headers: { 'content-type': 'application/json', origin, ...headers }, body: JSON.stringify(body), ...(ip && { ip }) })
  return { dir, path, legacyPath, auth, store, sessions, settings, app, fetch, json }
}

type Server = ReturnType<typeof server>

const cookieOf = (response: Response, name: string) =>
  response.headers
    .getSetCookie()
    .find((line) => line.startsWith(`${name}=`))
    ?.split(';')[0]!
    .slice(name.length + 1)

async function setUp(s: Server) {
  const token = s.auth.rotateSetupToken()!
  const response = await s.json('POST', '/api/auth/setup', { token, email, password })
  expect(response.status).toBe(201)
  return { token, response, session: { sessionId: cookieOf(response, 'bangent_session')!, csrfToken: cookieOf(response, 'bangent_csrf')! } }
}

type Session = { sessionId: string; csrfToken: string }

function as(s: Server, session: Session, path: string, init: RequestInit = {}) {
  const request = new Request(`${origin}${path}`, init)
  return s.app.fetch(new Request(request, { headers: sessionHeaders(request, session) }), { ip: '203.0.113.7' })
}

const body = async (response: Response) => ({ status: response.status, body: await response.json() })

const protectedRoutes: [string, string][] = [
  ['GET', '/api/config'],
  ['GET', '/api/providers'],
  ['GET', '/api/settings'],
  ['PUT', '/api/settings'],
  ['DELETE', '/api/settings/credential'],
  ['GET', '/api/sessions'],
  ['POST', '/api/sessions'],
  ['GET', '/api/sessions/session-x'],
  ['GET', '/api/sessions/session-x/attachments/00000000-0000-0000-0000-000000000000'],
  ['GET', '/api/files?q=a'],
  ['POST', '/api/chat'],
  ['GET', '/api/chat/run-x/stream'],
  ['POST', '/api/chat/run-x/stop'],
  ['POST', '/api/chat/run-x/approvals/req-x'],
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
    const response = await s.fetch('/api/chat/run-x/stream', { headers: { accept: 'text/event-stream' } })
    expect(response.status).toBe(401)
    expect(response.headers.get('content-type')).toStartWith('application/json')
  })
})

describe('setup', () => {
  test('the token works once, makes one argon2id account and signs it in; the token is gone', async () => {
    const s = server()
    const first = s.auth.rotateSetupToken()!
    const token = s.auth.rotateSetupToken()!
    expect(token).not.toBe(first)
    expect((await s.json('POST', '/api/auth/setup', { token: first, email, password })).status).toBe(401)
    const { response } = await (async () => {
      const response = await s.json('POST', '/api/auth/setup', { token, email, password })
      return { response }
    })()
    expect(await body(response.clone())).toEqual({ status: 201, body: { user: { email: 'owner@example.test' } } })
    expect(cookieOf(response, 'bangent_session')).toBeString()
    expect(await body(await s.json('POST', '/api/auth/setup', { token, email: 'other@example.test', password }))).toEqual({
      status: 409,
      body: { error: { code: 'setup-complete', message: 'This server already has its account. Sign in instead.' } },
    })
    const db = new Database(s.path, { readonly: true })
    const users = db.query<{ email: string; password_hash: string }, []>('SELECT email, password_hash FROM users').all()
    expect(users).toHaveLength(1)
    expect(users[0]!.email).toBe('owner@example.test')
    expect(users[0]!.password_hash).toStartWith('$argon2id$')
    expect(users[0]!.password_hash).not.toContain(password)
    expect(db.query('SELECT count(*) AS n FROM setup_tokens').get()).toEqual({ n: 0 })
    expect(s.auth.rotateSetupToken()).toBeUndefined()
    expect(await body(await s.fetch('/api/auth/state'))).toEqual({ status: 200, body: { setupRequired: false } })
  })

  test('a short password and a missing email are refused and keep the token', async () => {
    const s = server()
    const token = s.auth.rotateSetupToken()!
    expect((await s.json('POST', '/api/auth/setup', { token, email, password: 'short' })).status).toBe(400)
    expect((await s.json('POST', '/api/auth/setup', { token, email: 'nobody', password })).status).toBe(400)
    expect((await s.json('POST', '/api/auth/setup', { token, email, password })).status).toBe(201)
  })

  test('data made before the account belongs to the owner, and the legacy settings file moves into the database', async () => {
    const legacySettings = { version: 1, provider: 'deepseek', model: 'deepseek-flash', credentials: { deepseek: { auth: 'api-key', value: 'test-legacy-not-a-key-0123' } } }
    const s = server({}, { legacySettings })
    const raw = new Database(s.path)
    raw.run("INSERT INTO sessions (session_id, title, model, created_at, updated_at) VALUES ('session-legacy', 'Old chat', 'm', 1, 1)")
    raw.close()
    s.store.create('run-legacy')
    expect(s.settings.get()?.provider).toBe('deepseek')
    const { session } = await setUp(s)
    const listed = await body(await as(s, session, '/api/sessions'))
    expect(listed).toEqual({ status: 200, body: { sessions: [{ id: 'session-legacy', title: 'Old chat', hasMessages: false }] } })
    expect(existsSync(s.legacyPath)).toBe(false)
    const db = new Database(s.path, { readonly: true })
    const owner = s.auth.ownerId()
    expect(db.query('SELECT user_id FROM user_settings').all()).toEqual([{ user_id: owner }])
    expect(db.query("SELECT user_id FROM runs WHERE run_id = 'run-legacy'").get()).toEqual({ user_id: owner })
    expect(s.settings.get()).toEqual({ provider: 'deepseek', model: 'deepseek-flash', credentials: { deepseek: { auth: 'api-key', value: 'test-legacy-not-a-key-0123' } } })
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
    for (let i = 0; i < 3; i++) await s.json('POST', '/api/auth/login', { email, password: 'still wrong' })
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
    for (let i = 0; i < 20; i++) await s.json('POST', '/api/auth/login', { email: `user${i}@example.test`, password: 'x' }, {}, '198.51.100.1')
    expect((await s.json('POST', '/api/auth/login', { email, password }, {}, '198.51.100.1')).status).toBe(429)
    expect((await s.json('POST', '/api/auth/login', { email, password }, {}, '198.51.100.2')).status).toBe(200)
  })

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
    const login = await s.json('POST', '/api/auth/login', { email, password }, { cookie: `bangent_session=${setupSession.sessionId}` })
    const session = { sessionId: cookieOf(login, 'bangent_session')!, csrfToken: cookieOf(login, 'bangent_csrf')! }
    expect(session.sessionId).not.toBe(setupSession.sessionId)
    expect((await as(s, setupSession, '/api/sessions')).status).toBe(401)
    expect((await as(s, session, '/api/sessions')).status).toBe(200)
    const logout = await as(s, session, '/api/auth/logout', { method: 'POST' })
    expect(logout.status).toBe(200)
    expect(logout.headers.getSetCookie().some((c) => c.startsWith('bangent_session=;'))).toBe(true)
    expect((await as(s, session, '/api/sessions')).status).toBe(401)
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
    const fresh = { sessionId: cookieOf(login, 'bangent_session')!, csrfToken: cookieOf(login, 'bangent_csrf')! }
    for (let i = 0; i < 6; i++) {
      now += 30 * 60 * 1000
      expect((await as(s, fresh, '/api/sessions')).status).toBe(i < 5 ? 200 : 401)
    }
  })

  test('the default timeouts are 12 hours idle and 30 days absolute, checked against stored timestamps', async () => {
    const s = server()
    const { session } = await setUp(s)
    const db = new Database(s.path)
    db.run(`UPDATE auth_sessions SET last_seen_at = ${Date.now() - 12 * 60 * 60 * 1000 + 60_000}`)
    expect((await as(s, session, '/api/sessions')).status).toBe(200)
    db.run(`UPDATE auth_sessions SET last_seen_at = ${Date.now() - 12 * 60 * 60 * 1000 - 1}`)
    expect((await as(s, session, '/api/sessions')).status).toBe(401)
    const login = await s.json('POST', '/api/auth/login', { email, password })
    const fresh = { sessionId: cookieOf(login, 'bangent_session')!, csrfToken: cookieOf(login, 'bangent_csrf')! }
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
      for (const [name, value] of Object.entries(headers)) value === '' ? sent.delete(name) : sent.set(name, value)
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
    const response = await as(s, session, '/api/settings?credential=test-not-a-key', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{}' })
    expect(response.status).toBe(400)
    expect(await response.text()).not.toContain('test-not-a-key')
  })
})

describe('ownership', () => {
  test("another account's sessions and runs are invisible to the owner, and its own cookie is refused", async () => {
    const s = server()
    const { session } = await setUp(s)
    const other = new Database(s.path)
    other.run("INSERT INTO users (user_id, email, password_hash, created_at) VALUES ('user-other', 'other@example.test', 'x', 9999999999999)")
    other.run("INSERT INTO sessions (session_id, user_id, title, model, created_at, updated_at) VALUES ('session-other', 'user-other', 'Theirs', 'm', 1, 1)")
    other.run(`INSERT INTO user_settings (user_id, body, updated_at) VALUES ('user-other', '{"version":1,"provider":"openai","credentials":{}}', 1)`)
    other.close()
    s.store.create('run-other', 'user-other')
    s.store.append('run-other', { type: 'start' })

    expect(await body(await as(s, session, '/api/sessions'))).toEqual({ status: 200, body: { sessions: [] } })
    expect((await as(s, session, '/api/sessions/session-other')).status).toBe(404)
    expect((await as(s, session, '/api/chat/run-other/stream')).status).toBe(404)
    expect((await as(s, session, '/api/chat/run-other/stop', { method: 'POST' })).status).toBe(404)
    expect((await as(s, session, '/api/chat', { method: 'POST', headers: { 'last-event-id': 'run-other:0' } })).status).toBe(404)
    expect(s.settings.get()).toBeUndefined()

    const otherLogin = new Database(s.path)
    const forged = { sessionId: 'forged-session-of-other', csrfToken: 'c' }
    const hashed = new Bun.CryptoHasher('sha256').update(forged.sessionId).digest('hex')
    otherLogin.run(`INSERT INTO auth_sessions (session_hash, user_id, csrf_token, created_at, last_seen_at) VALUES ('${hashed}', 'user-other', 'c', ${Date.now()}, ${Date.now()})`)
    otherLogin.close()
    expect(await body(await as(s, forged, '/api/chat/run-other/stop', { method: 'POST' }))).toEqual({
      status: 403,
      body: { error: { code: 'not-owner', message: 'This server serves its owner account only.' } },
    })
    expect((await s.fetch('/api/chat/run-other/stream')).status).toBe(401)
  })

  test("the owner's chat runs are recorded with the owner's id", async () => {
    const s = server()
    const { session } = await setUp(s)
    const chat = await as(s, session, '/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    })
    expect(chat.status).toBe(200)
    await chat.text()
    const runId = chat.headers.get('x-run-id')!
    expect(new Database(s.path, { readonly: true }).query('SELECT user_id FROM runs WHERE run_id = ?').get(runId)).toEqual({ user_id: s.auth.ownerId() })
  })

  test('workspaces live under the account directory; a pre-account workspace stays where its checkpoints are bound', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bangent-ws-'))
    dirs.push(dir)
    const provider = createSessionPiProvider({ runtime: {} as never, sessions: {} as never, workspaceRoot: dir, stateRoot: join(dir, 'state'), provider: {} as never })
    expect(provider.workspaceOf('session-new', 'user-abc')).toBe(join(dir, 'user-abc', 'session-new'))
    mkdirSync(join(dir, 'session-old'))
    expect(provider.workspaceOf('session-old', 'user-abc')).toBe(join(dir, 'session-old'))
    expect(() => provider.workspaceOf('session-new', '../escape')).toThrow()
  })
})

describe('pages', () => {
  test('setup first, then login with a same-origin next, then the app', async () => {
    const s = server()
    const page = (path: string, cookie?: string) => guardPage(new Request(`${origin}${path}`, cookie ? { headers: { cookie } } : {}), s.auth)
    const where = (response: Response | undefined) => (response ? `${response.status} ${response.headers.get('location')}` : 'serve')
    expect(['/', '/settings', '/s/session-1', '/login', '/setup'].map((path) => where(page(path)))).toEqual(['302 /setup', '302 /setup', '302 /setup', '302 /setup', 'serve'])
    const { session } = await setUp(s)
    expect(['/', '/settings', '/s/session-1?x=1', '/setup', '/login'].map((path) => where(page(path)))).toEqual([
      '302 /login?next=%2F',
      '302 /login?next=%2Fsettings',
      '302 /login?next=%2Fs%2Fsession-1%3Fx%3D1',
      '302 /login',
      'serve',
    ])
    const cookie = `bangent_session=${session.sessionId}`
    expect(['/', '/settings', '/login', '/login?next=/settings', '/setup'].map((path) => where(page(path, cookie)))).toEqual(['serve', 'serve', '302 /', '302 /settings', '302 /'])
  })

  test('next is only ever a path on this origin', () => {
    expect(['/s/a', '//evil.example', '/\\evil.example', 'https://evil.example', '/login', undefined].map(safeNext)).toEqual(['/s/a', '/', '/', '/', '/', '/'])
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
