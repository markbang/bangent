import { afterEach, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { join } from 'node:path'
import { PlatformAccess } from '@bangent/internal/platform-access'
import { csrfCookie, csrfHeader, loginConflictHeader, loginGenerationHeader, paths, sessionCookie } from '@bangent/protocol'
import { agentClient } from '../../src/agent-client'
import { createChatApp } from '../../src/app'
import { AuthService } from '../../src/auth/auth'
import type { AuthOptions } from '../../src/auth/auth'
import { cleanup, tempBase } from '../helpers'
import { ownerEmail, ownerPassword } from './helpers'

const origin = 'https://bangent.test'
const credentials = JSON.stringify({ email: ownerEmail, password: ownerPassword })
const services: Array<AuthService> = []
afterEach(() => {
  for (const service of services.splice(0)) {service.close()}
  cleanup()
})

function server(options: AuthOptions = {}) {
  const auth = new AuthService({ path: ':memory:', ...options })
  services.push(auth)
  const access = new PlatformAccess()
  const received: Array<Request> = []
  const agent = agentClient('http://agent', 'Bearer test-agent', async request => {
    received.push(request)
    return request.method === 'PATCH'
      ? Response.json({ error: { code: 'project-default-changed' } }, { status: 409 })
      : Response.json({ ok: true })
  })
  const app = createChatApp({ auth, access, agent })
  const send = (method: string, path: string, headers: Record<string, string> = {}, body?: BodyInit) =>
    app.fetch(new Request(origin + path, { method, headers: { origin, ...headers }, body }))
  const signIn = (path: string, headers?: Record<string, string>) => send('POST', path, headers, credentials)
  return { app, auth, access, received, send, signIn }
}

function binding(response: Response) {
  expect(response.ok).toBe(true)
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(response.headers.has('clear-site-data')).toBe(false)
  const pairs = response.headers.getSetCookie().map(value => value.split(';')[0])
  const csrf = pairs.find(pair => pair.startsWith(`${csrfCookie}=`))?.slice(csrfCookie.length + 1)
  const generation = response.headers.get(loginGenerationHeader)
  if (!csrf || !generation) {throw new Error('Sign-in did not bind this client')}
  expect(/^[A-Za-z0-9_-]{22,86}$/.test(generation)).toBe(true)
  expect(pairs.some(pair => pair.includes(generation))).toBe(false)
  return { cookie: pairs.join('; '), [csrfHeader]: csrf, [loginGenerationHeader]: generation }
}

async function conflict(response: Response) {
  expect(response.status).toBe(409)
  expect(response.headers.get(loginConflictHeader)).toBe('1')
  expect(response.headers.get('cache-control')).toBe('no-store')
  for (const name of [loginGenerationHeader, 'set-cookie', 'clear-site-data']) {expect(response.headers.has(name)).toBe(false)}
  expect(await response.json()).toEqual({ error: { code: 'login-changed', message: expect.stringMatching(/update.*sign in/i) } })
}

test('memory and preference count stay with the initiating browser login through delayed reads and confirmations', async () => {
  const s = server()
  const old = binding(await s.signIn(paths.setup))
  const current = binding(await s.signIn(paths.login))
  const path = paths.projectMemory('Atlas')
  for (const url of [path, paths.projectDefaultCount('Atlas')]) {
    await conflict(await s.send('GET', url, { ...current, [loginGenerationHeader]: old[loginGenerationHeader] }))
    expect((await s.send('GET', url, { authorization: `Bearer ${s.access.ownerKey}` })).status).toBe(403)
  }
  expect((await s.send('PATCH', path, { ...current, [csrfHeader]: 'wrong' })).status).toBe(403)
  const finish = Promise.withResolvers<void>()
  const write = s.send('PATCH', path, current, new ReadableStream<Uint8Array>({ async start(controller) {
    await finish.promise
    controller.enqueue(new TextEncoder().encode('{"action":"clear","revision":"old","confirmed":true}'))
    controller.close()
  } }))
  expect((await s.send('POST', paths.revokeLogin, current)).status).toBe(200)
  finish.resolve()
  await conflict(await write)
  expect(s.received).toEqual([])
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const app = createChatApp({ auth: s.auth, access: s.access, agent: async () => new Response(new ReadableStream({
    async start(controller) {
      started.resolve()
      await release.promise
      controller.enqueue(new TextEncoder().encode('{"status":"available","memory":{"summary":"sensitive"}}'))
      controller.close()
    },
  })) })
  const read = app.fetch(new Request(origin + path, { headers: old }))
  await started.promise
  expect((await s.send('POST', paths.revokeLogin, old)).status).toBe(200)
  release.resolve()
  await conflict(await read)
})

test('the original reply cannot outlive its login, even when the agent has already responded', async () => {
  const auth = new AuthService({ path: ':memory:' })
  services.push(auth)
  const started = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  const app = createChatApp({ auth, access: new PlatformAccess(), agent: async () => new Response(new ReadableStream({
    async start(controller) {
      started.resolve()
      await finish.promise
      controller.enqueue(new TextEncoder().encode('{"text":"Private answer"}'))
      controller.close()
    },
  })) })
  const post = (path: string, headers: Record<string, string>, body = '{}') =>
    app.fetch(new Request(origin + path, { method: 'POST', headers: { origin, ...headers }, body }))
  const login = binding(await post(paths.setup, {}, credentials))
  const path = paths.originalReply('retained')
  const missing = await post(path, { cookie: login.cookie, [loginGenerationHeader]: login[loginGenerationHeader] })
  expect(missing.status).toBe(403)
  expect(missing.headers.get('cache-control')).toContain('no-store')
  const read = post(path, login)
  await started.promise
  expect((await post(paths.revokeLogin, login)).status).toBe(200)
  finish.resolve()
  await conflict(await read)
  const denied = await post(path, login)
  expect(denied.status).toBe(401)
  expect(denied.headers.get('cache-control')).toContain('no-store')
})

test('follow-up management requires the original browser login through a slow request and response', async () => {
  const s = server()
  const old = binding(await s.signIn(paths.setup))
  const current = binding(await s.signIn(paths.login))
  const path = '/api/sessions/session-a/follow-ups'
  const stale = { ...current, [loginGenerationHeader]: old[loginGenerationHeader] }
  for (const method of ['GET', 'POST']) {
    const denied = await s.send(method, path, stale)
    expect(denied.status).toBe(409)
    expect(denied.headers.get(loginConflictHeader)).toBe('1')
    expect((await s.send(method, path, { authorization: `Bearer ${s.access.ownerKey}` })).status).toBe(403)
  }
  expect((await s.send('POST', path, { ...current, [csrfHeader]: 'wrong' })).status).toBe(403)
  const finish = Promise.withResolvers<void>()
  const body = new ReadableStream<Uint8Array>({ async start(controller) {
    await finish.promise
    controller.enqueue(new TextEncoder().encode('{"id":"digest","version":"1","action":"cancel"}'))
    controller.close()
  } })
  const write = s.send('POST', path, current, body)
  expect((await s.send('POST', paths.revokeLogin, current)).status).toBe(200)
  finish.resolve()
  expect((await write).status).toBe(409)
  expect(s.received).toEqual([])
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const app = createChatApp({ auth: s.auth, access: s.access, agent: async () => new Response(new ReadableStream({
    async start(controller) {
      started.resolve()
      await release.promise
      controller.enqueue(new TextEncoder().encode('{"items":["private schedule"]}'))
      controller.close()
    },
  })) })
  const read = app.fetch(new Request(origin + path, { headers: old }))
  await started.promise
  expect((await s.send('POST', paths.revokeLogin, old)).status).toBe(200)
  release.resolve()
  const response = await read
  expect(response.status).toBe(409)
  expect(response.headers.get(loginConflictHeader)).toBe('1')
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  expect(await response.text()).not.toContain('private schedule')
})

test('the workbench refuses bearer access, mismatched credentials and a read outliving its login', async () => {
  const s = server()
  const login = binding(await s.signIn(paths.setup))
  const path = `${paths.workbench}?project=app`
  for (const key of [loginGenerationHeader, csrfHeader]) {
    const denied = await s.send('GET', path, { ...login, [key]: 'stale' })
    expect(denied.status).toBe(409)
    expect(denied.headers.get(loginConflictHeader)).toBe('1')
  }
  expect((await s.send('GET', path, { authorization: `Bearer ${s.access.ownerKey}` })).status).toBe(403)
  expect(s.received).toEqual([])
  const app = createChatApp({ auth: s.auth, access: s.access, agent: async () => {
    expect((await s.send('POST', paths.revokeLogin, login)).status).toBe(200)
    return Response.json({ waiting: [{ question: 'Private question' }] })
  } })
  const response = await app.fetch(new Request(origin + path, { headers: login }))
  expect(response.status).toBe(409)
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  expect(await response.text()).not.toContain('Private question')
})

test('all Cookie writes check the initiating login before reading the body, forwarding, renewing or revoking', async () => {
  let now = 100_000
  const path = join(tempBase(), 'auth.sqlite')
  const s = server({ path, now: () => now, idleMs: 90_000 })
  const first = binding(await s.signIn(paths.setup))
  const current = binding(await s.signIn(paths.login))
  expect(first[loginGenerationHeader] === current[loginGenerationHeader]).toBe(false)
  const id = 'session-a'
  const writes = {
    POST: [paths.login, paths.setup, paths.logout, paths.revokeLogin, paths.sessions, paths.projects, paths.extensions,
      paths.acknowledgeResult(id), paths.restore(id), paths.search(id), paths.originalReply(id), paths.prompt(id), paths.memoryCheck(id),
      paths.bash(id), paths.abort(id), paths.model(id), paths.thinking(id), paths.compact(id), paths.fork(id),
      paths.clone(id), paths.ui(id, 'choice'), paths.trust(id), paths.attachments(id), paths.attachmentUploads(id), paths.fileCheck(id)],
    PUT: [paths.settingsProvider('provider'), paths.settingsModel, paths.settingsModelOverrides, paths.draft(id)],
    PATCH: [paths.session(id), paths.projectDefaults(id, 'atlas'), paths.attachmentUpload(id, 'upload')],
    DELETE: [paths.settingsProvider('provider'), paths.extensions, paths.project('atlas'), paths.session(id), paths.attachmentUpload(id, 'upload')],
  }
  now += 65_000
  const missing = { cookie: current.cookie, [csrfHeader]: current[csrfHeader] }
  const stale = { ...current, [loginGenerationHeader]: first[loginGenerationHeader] }
  for (const [method, routes] of Object.entries(writes)) {
    for (const path of routes) {
      for (const headers of [missing, stale]) {
        const request = new Request(origin + path, { method, headers: { origin, ...headers }, body: 'unread' })
        await conflict(await s.app.fetch(request))
        expect(request.bodyUsed).toBe(false)
      }
    }
  }
  for (const ua of ['Bangent-Android/0.13.0', 'curl/8.9', 'Mozilla/5.0']) {
    await conflict(await s.send('POST', paths.sessions, { ...missing, 'user-agent': ua }))
  }
  const duplicate = new Headers({ origin, ...current })
  duplicate.append(loginGenerationHeader, first[loginGenerationHeader])
  await conflict(await s.app.fetch(new Request(origin + paths.sessions, { method: 'POST', headers: duplicate })))
  await conflict(await s.send('GET', paths.me, { ...current, [csrfHeader]: first[csrfHeader] }))
  expect((await s.send('POST', paths.sessions, { ...current, [csrfHeader]: 'wrong' })).status).toBe(403)
  expect((await s.send('POST', paths.sessions, { ...current, origin: 'https://other.test' })).status).toBe(403)
  expect((await s.send('POST', paths.sessions, { [loginGenerationHeader]: current[loginGenerationHeader] })).status).toBe(401)
  expect(s.received.length).toBe(0)
  now += 25_000
  expect((await s.send('GET', paths.me, current)).status).toBe(401)
  const db = new Database(path, { readonly: true })
  expect(db.query('SELECT count(*) AS n FROM auth_sessions WHERE last_seen_at = 100000').get()).toEqual({ n: 2 })
  expect(db.query('SELECT count(*) AS n FROM login_failures').get()).toEqual({ n: 0 })
  db.close()
})

test('a pre-upgrade cookie bootstraps without rotation; two API instances agree, an independent installation does not', async () => {
  const path = join(tempBase(), 'auth.sqlite')
  const s = server({ path })
  await s.signIn(paths.setup)
  const sessionId = crypto.randomUUID()
  const csrf = crypto.randomUUID()
  const db = new Database(path)
  const hash = new Bun.CryptoHasher('sha256').update(sessionId).digest('hex')
  db.query('INSERT INTO auth_sessions (session_hash, user_id, csrf_token, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)')
    .run(hash, s.auth.ownerId()!, csrf, Date.now(), Date.now())
  db.close()
  const cookie = `${sessionCookie}=${sessionId}; ${csrfCookie}=${csrf}`
  const me = await s.send('GET', paths.me, { cookie })
  expect(me.status).toBe(200)
  expect(me.headers.get('cache-control')).toBe('no-store')
  expect(me.headers.has('set-cookie')).toBe(false)
  const generation = me.headers.get(loginGenerationHeader)
  if (!generation) {throw new Error('Missing bootstrap generation')}
  expect([sessionId, csrf, s.auth.ownerId(), hash].includes(generation)).toBe(false)
  expect(await me.json()).toEqual({ user: { email: ownerEmail } })
  const second = server({ path })
  const headers = { cookie, [csrfHeader]: csrf, [loginGenerationHeader]: generation }
  expect((await second.send('GET', paths.me, headers)).headers.get(loginGenerationHeader) === generation).toBe(true)
  const elsewhere = server()
  const other = binding(await elsewhere.signIn(paths.setup))
  await conflict(await elsewhere.send('POST', paths.sessions, { ...other, [loginGenerationHeader]: generation }))
  for (const ua of ['Bangent-Android/0.13.1', 'curl/8.9']) {
    expect((await second.send('POST', paths.sessions, { ...headers, 'user-agent': ua })).status).toBe(200)
  }
  expect(second.received.length).toBe(2)
  for (const name of [loginGenerationHeader, csrfHeader, 'cookie']) {expect(second.received[0].headers.has(name)).toBe(false)}
  const business = await second.send('PATCH', paths.projectDefaults('session-a', 'atlas'), headers)
  expect(business.status).toBe(409)
  expect(business.headers.has(loginConflictHeader)).toBe(false)
  expect(await business.json()).toMatchObject({ error: { code: 'project-default-changed' } })
})

test('an old login form cannot replace an active login or spend its failure budget; concurrent reauthentication has one winner', async () => {
  const s = server({ limits: { account: 1 } })
  const original = binding(await s.signIn(paths.setup))
  await conflict(await s.signIn(paths.login, { cookie: original.cookie }))
  await conflict(await s.send('POST', paths.login, { ...original, [loginGenerationHeader]: 'stale' }, JSON.stringify({ email: ownerEmail, password: 'wrong' })))
  expect((await s.signIn(paths.login, { ...original, [csrfHeader]: 'wrong' })).status).toBe(403)
  const results = await Promise.all([s.signIn(paths.login, original), s.signIn(paths.login, original)])
  expect(results.map(r => r.status).sort((a, b) => a - b)).toEqual([200, 409])
  await conflict(results.find(r => !r.ok)!)
  const fresh = binding(results.find(r => r.ok)!)
  expect((await s.send('GET', paths.me, original)).status).toBe(401)
  const late = await s.signIn(paths.login, original)
  expect(late.status).toBe(401)
  expect(late.headers.has('set-cookie')).toBe(false)
  await conflict(await s.signIn(paths.login, { ...fresh, [loginGenerationHeader]: original[loginGenerationHeader] }))
  expect((await s.send('GET', paths.me, fresh)).status).toBe(200)
})

test('logout wins over a pending replacement, including when its body arrives after an independent sign-in', async () => {
  const s = server()
  const original = binding(await s.signIn(paths.setup))
  let finish!: () => void
  const body = new ReadableStream<Uint8Array>({ start(controller) {
    finish = () => { controller.enqueue(new TextEncoder().encode(credentials)); controller.close() }
  } })
  const pending = s.send('POST', paths.login, original, body)
  expect((await s.send('POST', paths.revokeLogin, original)).status).toBe(200)
  const replacement = binding(await s.signIn(paths.login, { cookie: original.cookie }))
  finish()
  await conflict(await pending)
  expect((await s.send('GET', paths.me, replacement)).status).toBe(200)
})

test('out-of-order anonymous login cookies cannot authorize another document’s work or late logout', async () => {
  const s = server()
  const delayed = binding(await s.signIn(paths.setup))
  const page = binding(await s.signIn(paths.login))
  await conflict(await s.send('GET', paths.me, { cookie: delayed.cookie, [csrfHeader]: page[csrfHeader] }))
  const changed = { ...delayed, [loginGenerationHeader]: page[loginGenerationHeader] }
  await conflict(await s.send('GET', paths.me, changed))
  await conflict(await s.send('POST', paths.sessions, changed))
  for (const route of [paths.logout, paths.revokeLogin]) {await conflict(await s.send('POST', route, changed))}
  expect(s.received.length).toBe(0)
  for (const [route, login] of [[paths.logout, page], [paths.revokeLogin, delayed]] as const) {
    expect((await s.send('GET', paths.me, login)).status).toBe(200)
    const logout = await s.send('POST', route, login)
    expect(logout.status).toBe(200)
    expect(logout.headers.has('set-cookie')).toBe(false)
    expect(logout.headers.has('clear-site-data')).toBe(false)
    expect((await s.send('POST', route, login)).status).toBe(401)
  }
})

test('platform CLI and scoped command bearers keep their own permissions, never fallback to cookies', async () => {
  const s = server()
  const login = binding(await s.signIn(paths.setup))
  const cli = { authorization: `Bearer ${s.access.ownerKey}` }
  const scoped = { authorization: `Bearer ${s.access.sessionKey('session-a')}` }
  expect((await s.send('POST', paths.sessions, cli)).status).toBe(200)
  expect((await s.send('POST', paths.prompt('session-a'), scoped)).status).toBe(200)
  expect((await s.send('POST', paths.prompt('session-b'), scoped)).status).toBe(401)
  expect((await s.send('POST', paths.trust('session-a'), cli)).status).toBe(401)
  expect((await s.send('POST', paths.sessions, { ...login, ...scoped })).status).toBe(401)
  for (const path of [paths.login, paths.logout, paths.revokeLogin]) {
    expect((await s.send('POST', path, { ...login, ...cli })).status).toBe(401)
  }
  expect((await s.send('GET', paths.me, login)).status).toBe(200)
  expect(s.received.length).toBe(2)
})
