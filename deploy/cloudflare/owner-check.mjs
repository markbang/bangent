import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'

const origin = 'https://computer.example'
const state = '/api/auth/state'
const setup = '/api/auth/setup'
const login = '/api/auth/login'
const me = '/api/auth/me'
const generation = 'x-bangent-login-generation'
const csrf = 'x-csrf-token'
const random = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex')
const credentials = () => ({ email: 'owner@example.test', password: random() })

function options(bindings) {
  return convertV4MiniflareOptions({
    host: '127.0.0.1',
    modules: true,
    scriptPath: '.wrangler/bundle/worker.js',
    compatibilityDate: '2026-12-01',
    compatibilityFlags: ['nodejs_compat', 'fetch_redirect_error'],
    bindings: { BANGENT_PROVIDER: 'fake', ...bindings },
    durableObjects: {
      COMPUTER: { className: 'ComputerDO', useSQLite: true },
      WORKSPACES: { className: 'WorkspaceDO', useSQLite: true },
      RUNTIMES: { className: 'RuntimeDO', useSQLite: true },
      RELAY: { className: 'RelayDO', useSQLite: true },
    },
    r2Buckets: ['OBJECTS'],
    outboundService: () => new Response(null, { status: 403 }),
  })
}

function site(t, secrets) {
  const mf = new Miniflare(options(secrets))
  t.after(() => mf.dispose())
  return {
    restart: (bindings) => mf.setOptions(options(bindings)),
    send: (path, body, headers) => mf.dispatchFetch(origin + path, {
      redirect: 'manual',
      method: body === undefined ? 'GET' : 'POST',
      headers: { origin, 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    }),
  }
}

function session(response) {
  const cookie = response.headers.getSetCookie().map((part) => part.split(';')[0]).join('; ')
  const headers = { cookie, [csrf]: cookie.match(/bangent_csrf=([^;]+)/)?.[1], [generation]: response.headers.get(generation) }
  assert.ok(headers[csrf] && headers[generation])
  return headers
}

await test('missing, weak or partial configuration fails closed', async (t) => {
  const { send, restart } = site(t, {})
  for (const bindings of [{}, { BANGENT_SETUP_TOKEN: 'short' }, { BANGENT_SETUP_TOKEN: 'a'.repeat(64) },
    { BANGENT_SETUP_TOKEN: random(), BANGENT_OWNER_PASSWORD: random() }]) {
    await restart(bindings)
    for (const path of ['/', '/setup', '/api/health', state, me]) {
      assert.equal((await send(path)).status, 503)
    }
    assert.equal((await send(setup, credentials())).status, 503)
    assert.equal((await send(login, credentials())).status, 503)
  }
})

await test('a single claim wins, signs in and stays closed across restarts and token rotation', async (t) => {
  const setupToken = random()
  const { send, restart } = site(t, { BANGENT_SETUP_TOKEN: setupToken })
  assert.equal((await send('/')).headers.get('location'), '/setup')
  assert.match(await (await send('/setup')).text(), /<!DOCTYPE html>/i)
  assert.deepEqual(await (await send(state)).json(), { setupRequired: true, setupTokenRequired: true })
  assert.equal((await send('/api/health')).status, 503)
  assert.equal((await send('/api/settings')).status, 401)
  const first = credentials()
  const attempt = { ...first, setupToken }
  assert.equal((await send(login, first)).status, 401)
  assert.equal((await send(setup, attempt, { origin: 'https://elsewhere.example' })).status, 403)
  assert.equal((await send(setup, attempt, { [generation]: 'stale' })).status, 401)
  assert.equal((await send(`${setup}?unexpected=1`, attempt)).status, 400)
  assert.equal((await send(setup, first)).status, 403)
  assert.equal((await send(setup, { ...attempt, setupToken: random() })).status, 403)
  assert.equal((await send(setup, { ...attempt, email: 'invalid' })).status, 400)
  assert.equal((await send(setup, { ...attempt, password: random().slice(0, 15) })).status, 400)
  assert.equal((await send(setup, { ...attempt, password: ' '.repeat(16) })).status, 400)
  const second = { email: 'another@example.test', password: random().slice(0, 16) }
  const candidates = [first, second]
  const results = await Promise.all(candidates.map((owner) => send(setup, { ...owner, email: owner.email.toUpperCase(), setupToken })))
  assert.deepEqual(results.map((response) => response.status).sort((a, b) => a - b), [201, 409])
  const winner = results.findIndex((response) => response.status === 201)
  const owner = candidates[winner]
  const headers = session(results[winner])
  assert.equal(results[1 - winner].headers.has('set-cookie'), false)
  assert.deepEqual(await results[winner].json(), { user: { email: owner.email } })
  assert.equal((await send('/api/health')).status, 200)
  assert.deepEqual(await (await send(state)).json(), { setupRequired: false })
  assert.equal((await send('/setup')).headers.get('location'), '/login')
  assert.equal((await send(setup, attempt)).status, 409)
  assert.equal((await send(login, candidates[1 - winner])).status, 401)
  assert.equal((await send(login, { ...owner, password: random() })).status, 401)
  const logout = '/api/auth/logout'
  assert.equal((await send(logout, {}, { cookie: headers.cookie })).status, 409)
  assert.equal((await send(logout, {}, { ...headers, [csrf]: 'invalid' })).status, 403)
  for (const bindings of [{}, { BANGENT_SETUP_TOKEN: random() }]) {
    await restart(bindings)
    assert.equal((await send(me, undefined, headers)).headers.get(generation), headers[generation])
    assert.equal((await send(setup, { ...first, setupToken: bindings.BANGENT_SETUP_TOKEN })).status, 409)
  }
  assert.equal((await send(logout, {}, headers)).status, 200)
  assert.equal((await send(me, undefined, headers)).status, 401)
  const renewed = session(await send(login, owner))
  const override = credentials()
  await restart({ BANGENT_OWNER_EMAIL: override.email, BANGENT_OWNER_PASSWORD: override.password })
  assert.equal((await send(me, undefined, renewed)).status, 401)
  assert.equal((await send(login, owner)).status, 401)
  assert.equal((await send(login, override)).status, 200)
  await restart({ BANGENT_SETUP_TOKEN: setupToken })
  assert.equal((await send(setup, attempt)).status, 503)
  assert.equal((await send(login, owner)).status, 503)
})

await test('failed setup attempts share the persistent login throttle', async (t) => {
  const setupToken = random()
  const { send, restart } = site(t, { BANGENT_SETUP_TOKEN: setupToken })
  for (let i = 0; i < 10; i++) {
    assert.equal((await send(setup, credentials())).status, 403)
  }
  await restart({ BANGENT_SETUP_TOKEN: setupToken })
  assert.equal((await send(setup, { ...credentials(), setupToken })).status, 429)
})

await test('deployment credentials win and their removal never enables setup', async (t) => {
  const original = credentials()
  const config = { BANGENT_OWNER_EMAIL: original.email, BANGENT_OWNER_PASSWORD: original.password, BANGENT_SETUP_TOKEN: random() }
  const { send, restart } = site(t, config)
  assert.deepEqual(await (await send(state)).json(), { setupRequired: false })
  const attempt = { ...credentials(), setupToken: config.BANGENT_SETUP_TOKEN }
  assert.equal((await send(setup, attempt)).status, 409)
  const headers = session(await send(login, original))
  const replacement = credentials()
  await restart({ ...config, BANGENT_OWNER_PASSWORD: replacement.password })
  assert.equal((await send(me, undefined, headers)).status, 401)
  assert.equal((await send(login, original)).status, 401)
  assert.equal((await send(login, replacement)).status, 200)
  await restart({ BANGENT_SETUP_TOKEN: random() })
  assert.equal((await send('/setup')).status, 503)
  assert.equal((await send(setup, attempt)).status, 503)
  assert.equal((await send(state)).status, 503)
})
