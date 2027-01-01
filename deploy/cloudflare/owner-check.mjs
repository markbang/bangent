import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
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

function options(bindings, outboundService) {
  return convertV4MiniflareOptions({
    host: '127.0.0.1',
    modules: true,
    scriptPath: '.wrangler/bundle/worker.js',
    compatibilityDate: '2026-12-01',
    compatibilityFlags: ['nodejs_compat', 'fetch_redirect_error'],
    bindings,
    durableObjects: {
      COMPUTER: { className: 'ComputerDO', useSQLite: true },
      WORKSPACES: { className: 'WorkspaceDO', useSQLite: true },
      RUNTIMES: { className: 'RuntimeDO', useSQLite: true },
      RELAY: { className: 'RelayDO', useSQLite: true },
    },
    r2Buckets: ['OBJECTS'],
    outboundService: outboundService ?? (() => new Response(null, { status: 403 })),
  })
}

function site(t, secrets, outboundService) {
  const mf = new Miniflare(options(secrets, outboundService))
  t.after(() => mf.dispose())
  return {
    restart: (bindings) => mf.setOptions(options(bindings, outboundService)),
    send: (path, body, headers, method = body === undefined ? 'GET' : 'POST') => mf.dispatchFetch(origin + path, {
      redirect: 'manual',
      method,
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

await test('first login → discover and test → chat → rotate → restart → remove without rerouting history', async (t) => {
  const setupToken = random()
  const key = random()
  const tenant = random()
  const replacement = random()
  const variable = { name: 'GH_TOKEN', value: random() }
  const secrets = [key, tenant, replacement, setupToken, variable.value]
  const publicOnly = text => assert.ok(!secrets.some(value => text.includes(value)), 'private credential in response or payload')
  const baseUrl = 'https://models.example/gateway/v1'
  const calls = []
  const { send, restart } = site(t, { BANGENT_SETUP_TOKEN: setupToken }, async request => {
    const payload = await request.text()
    publicOnly(request.url + payload)
    const authorization = request.headers.get('authorization')
    const rotated = authorization === `Bearer ${replacement}`
    calls.push({ rotated, url: request.url })
    if ((!rotated && authorization !== `Bearer ${key}`) || request.headers.get('x-tenant') !== tenant) {
      return Response.json({ error: { message: tenant } }, { status: 401 })
    }
    if (request.url === `${baseUrl}/models`) {
      return Response.json({ data: [{ id: 'vendor/chat' }, { id: key }, { id: 'vendor/chat' }, { id: 'test 1' }, { id: 'other' }] })
    }
    if (request.url !== `${baseUrl}/chat/completions`) {return new Response(null, { status: 403 })}
    const { model, tools, max_completion_tokens, max_tokens, reasoning_effort } = JSON.parse(payload)
    Object.assign(calls.at(-1), { max: max_completion_tokens ?? max_tokens, effort: reasoning_effort })
    const content = !tools?.length ? 'OK' : `answered by ${model} ${rotated ? 'after' : 'before'} rotation`
    const event = { id: 'fixture', choices: [{ index: 0, delta: { content }, finish_reason: 'stop' }] }
    return new Response(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
  })
  const headers = session(await send(setup, { ...credentials(), setupToken }))
  async function json(path, body, method, extra = {}, expected = 200) {
    const response = await send(path, body, { ...headers, ...extra }, method)
    const text = await response.text()
    publicOnly(text)
    assert.equal(response.status, expected, `${path}: ${response.status}`)
    return JSON.parse(text)
  }
  const environment = '/api/settings/environment'
  assert.equal((await send(environment, variable, {}, 'PUT')).status, 401)
  await json(environment, variable, 'PUT', { [csrf]: 'wrong' }, 403)
  await json(`${environment}?unexpected=1`, variable, 'PUT', {}, 400)
  for (const entry of [{ name: 'BASH_ENV' }, { name: 'PATH' }, { name: 'BAD-NAME' }, { value: 'two\nlines' }, { value: '值'.repeat(1400) }]) {
    await json(environment, { ...variable, ...entry }, 'PUT', {}, 400)
  }
  const [handle] = (await json(environment, variable, 'PUT')).environment
  assert.equal(handle.name, variable.name)
  await json(environment, variable, 'PUT', {}, 409)
  const endpoint = '/api/settings/providers'
  const provider = { name: 'Gateway', baseUrl, apiKey: key, api: 'openai-completions', models: ['vendor/chat', 'other'], headers: [{ name: 'X-Tenant', value: tenant }] }
  assert.equal((await send('/', undefined, headers)).headers.get('location'), '/settings')
  assert.equal((await send(endpoint, provider)).status, 401)
  await json(endpoint, provider, 'POST', { [csrf]: 'wrong' }, 403)
  for (const patch of [{ baseUrl: 'http://models.example' }, { baseUrl: `${baseUrl}?key=${key}` }, { headers: [{ name: 'Host', value: tenant }] }]) {
    await json(`${endpoint}/discover`, { ...provider, ...patch }, 'POST', {}, 400)
  }
  assert.equal(calls.length, 0)
  assert.deepEqual((await json(`${endpoint}/discover`, { ...provider, models: [] })).models, provider.models)
  await json(`${endpoint}/test`, { ...provider, apiKey: 'invalid' }, 'POST', {}, 502)
  assert.ok((await json(`${endpoint}/test`, provider)).ok)
  assert.equal((await json('/api/settings')).model, null)
  const view = await json(endpoint, provider)
  const first = view.providers[0]
  const path = `${endpoint}/${first.id}`
  assert.equal(view.model, `${first.id}/vendor/chat`)
  assert.equal(view.models[0].providerName, 'Gateway')
  const tuningPath = '/api/settings/model-overrides'
  const configure = (override, expected, revision = view.modelRevision) => json(tuningPath, {
    revision, modelOverrides: { [view.model]: override },
  }, 'PUT', {}, expected)
  for (const bad of [{ contextWindow: 1 }, { contextWindow: 4096, maxTokens: 5000 }, { maxTokens: -1 },
    { thinkingLevels: ['high', 'high'] }, { thinkingLevel: 'low' }, { thinkingLevels: ['off'], thinkingLevel: 'high' },
    { thinkingLevels: ['unknown'] }, { baseUrl: 'https://elsewhere.example' }]) {
    await configure(bad, 400)
  }
  const override = { contextWindow: 500_000, maxTokens: 128_000, thinkingLevels: ['low', 'high', 'xhigh', 'max'], thinkingLevel: 'high' }
  const tuned = await configure(override, 200)
  assert.deepEqual(tuned.modelOverrides, { [view.model]: override })
  assert.equal(tuned.models[1].contextWindow, view.models[1].contextWindow)
  await configure({}, 409)
  assert.deepEqual(first.headerNames, ['x-tenant'])
  assert.equal((await send('/', undefined, headers)).status, 200)
  const chat = `/api/sessions/${(await json('/api/sessions', {}, 'POST', {}, 201)).session.id}`
  async function prompt(expected) {
    await json(`${chat}/prompt`, { text: 'hello', requestId: crypto.randomUUID() })
    for (let i = 0; i < 120; i++) {
      const { view } = await json(chat)
      if (!view.running && JSON.stringify(view.messages.at(-1)).includes(expected)) {return}
      await delay(50)
    }
    assert.fail(`Expected: ${expected}`)
  }
  await prompt('answered by vendor/chat before rotation')
  assert.equal(calls.at(-1).effort, 'high')
  assert.equal(calls.at(-1).max, 128_000)
  assert.equal((await json(`${chat}/stats`)).contextUsage.contextWindow, 500_000)
  const edit = { ...first.config, id: first.id, revision: first.revision, headers: [{ name: 'x-tenant' }] }
  const count = calls.length
  await json(`${endpoint}/test`, { ...edit, baseUrl: `${baseUrl}/other` }, 'POST', {}, 400)
  assert.equal(calls.length, count)
  const updated = (await json(path, { ...edit, apiKey: replacement, name: 'Updated' }, 'PUT')).providers[0]
  await json(path, edit, 'PUT', {}, 409)
  await json(path, undefined, 'DELETE', { 'if-match': `"${first.revision}"` }, 409)
  await prompt('answered by vendor/chat after rotation')
  await restart({})
  const saved = await json('/api/settings/model', { provider: first.id, model: 'other' }, 'PUT')
  assert.equal(saved.model, `${first.id}/other`)
  assert.deepEqual(saved.environment, [handle])
  assert.deepEqual(saved.modelOverrides, tuned.modelOverrides)
  assert.equal((await json(`${chat}/models`)).models[0].thinkingLevel, 'high')
  const reset = await json(tuningPath, { revision: saved.modelRevision, modelOverrides: {} }, 'PUT')
  assert.equal(reset.models[0].contextWindow, view.models[0].contextWindow)
  assert.equal((await json(`${chat}/stats`)).contextUsage.contextWindow, view.models[0].contextWindow)
  assert.ok((await json(`${endpoint}/test`, { ...edit, revision: updated.revision })).ok)
  assert.ok(calls.at(-1).rotated)
  const second = await json(endpoint, { ...provider, name: 'Backup' })
  assert.equal(second.providers.length, 2)
  const remaining = await json(path, undefined, 'DELETE', { 'if-match': `"${updated.revision}"` })
  assert.equal(remaining.providers[0].config.name, 'Backup')
  const before = calls.length
  const refusal = await json(`${chat}/prompt`, { text: 'private history' }, 'POST', {}, 409)
  assert.equal(refusal.error.code, 'model-unavailable')
  assert.equal((await json(chat)).view.messages.length, 4)
  assert.equal(calls.length, before)
})
