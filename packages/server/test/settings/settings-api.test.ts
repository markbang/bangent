import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { JsonObject } from '@bangent/protocol'
import { FakeProvider } from '../../../agent/src/fake/fake-openai'
import { agentDirOf, assistantText, boot, cleanup, follow, parseTestBody, settled, tempBase as freshBase } from '../helpers';
import type { Booted } from '../helpers';

const key = 'test-settings-not-a-key-0123456789'
const otherKey = 'test-settings-oat-not-a-token-5555'
const secrets = [key, otherKey]
const fake = new FakeProvider()
const fakeUrl = fake.start()
const requests: Array<{ model: string }> = []
fake.attach({ add(dir, raw) {
  if (dir !== 'provider') {return}
  if (typeof raw !== 'object' || raw === null || !('model' in raw) || typeof raw.model !== 'string') {
    throw new Error('Expected a provider request with a model')
  }
  requests.push({ model: raw.model })
} })

const booted: Array<Booted> = []
/** Every response body, log line and console line of the test, to check that no key reaches any of them. */
let output: Array<string> = []
let spies: Array<{ mockRestore(): void }> = []

beforeEach(() => {
  output = []
  spies = (['log', 'error', 'warn'] as const).map((level) => spyOn(console, level).mockImplementation((...args: Array<unknown>) => void output.push(args.map(String).join(' '))))
})

afterEach(async () => {
  for (const server of booted.splice(0)) {
    output.push(...server.logs)
    await server.close()
  }
  for (const spy of spies) {spy.mockRestore()}
  for (const secret of secrets) {expect(output.join('\n')).not.toContain(secret)}
  cleanup()
})
afterAll(() => fake.stop())

const tempBase = () => ({ base: freshBase() })

async function start(base: string, env: Record<string, string> = { BANGENT_PROVIDER: 'pi' }): Promise<Booted> {
  const server = await boot(base, { env })
  booted.push(server)
  return server
}

async function call(server: Booted, method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const response = await server.request(method, path, body)
  const text = await response.text()
  output.push(text)
  return { status: response.status, body: JSON.parse(text) }
}

/** One prompt, in a new session unless `session` names one: what Pi answered, or why it refused. */
async function chat(server: Booted, text: string, session?: string): Promise<{ refused?: string; text: string; model?: string }> {
  const id = session ?? (await server.session())
  const snapshot = await server.snapshot(id)
  const sent = await server.call<{ error: { message: string } }>('POST', `/api/sessions/${id}/prompt`, { text })
  output.push(JSON.stringify(sent.body))
  if (sent.status !== 200) {return { refused: sent.body.error.message, text: '' }}
  const { view } = await follow(server, id, settled, { from: snapshot })
  output.push(JSON.stringify(view))
  const reply = [...view.messages].reverse().find((message) => message.role === 'assistant')
  return { text: assistantText(view), ...(reply?.role === 'assistant' && reply.model && { model: reply.model }) }
}

/** Writes one of Pi's files, as a person or the agent would. */
function writeAgentFile(base: string, name: string, value: unknown) {
  mkdirSync(agentDirOf(base), { recursive: true })
  writeFileSync(join(agentDirOf(base), name), typeof value === 'string' ? value : JSON.stringify(value))
}

const fakeModel = (id: string) => ({ id, name: id, reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128_000, maxTokens: 4096 })
const fakeEntry = (models = ['fake-1']) => ({ baseUrl: fakeUrl, api: 'openai-completions', models: models.map(fakeModel) })
const readAgentFile = (base: string, name: string) => parseTestBody<JsonObject>(readFileSync(join(agentDirOf(base), name), 'utf8'))
const noModel = (base: string) => `no model is available: add a provider and its key in Settings or in ${join(agentDirOf(base), 'models.json')}`

describe('settings API on Pi files', () => {
  test('GET /api/settings answers what Pi makes of its files and never a key', async () => {
    const { base: empty } = tempBase()
    const unset = await call(await start(empty), 'GET', '/api/settings')
    const { base: ready } = tempBase()
    const readyModels = [{ ...fakeModel('fake-1'), name: 'Local editor', contextWindow: 96_000 }]
    writeAgentFile(ready, 'models.json', { providers: { fake: { ...fakeEntry(), apiKey: key, models: readyModels } } })
    writeAgentFile(ready, 'settings.json', { defaultProvider: 'fake', defaultModel: 'fake-1' })
    const configured = await call(await start(ready), 'GET', '/api/settings')
    expect(unset).toEqual({ status: 200, body: { provider: 'pi', status: 'needs-setup', model: null, providers: [], models: [], modelOverrides: {}, agentDir: agentDirOf(empty), error: noModel(empty) } })
    expect(configured).toEqual({
      status: 200,
      body: { provider: 'pi', status: 'ready', model: 'fake/fake-1', providers: [{ id: 'fake', key: true, config: { baseUrl: fakeUrl, api: 'openai-completions', models: readyModels } }], models: [{ provider: 'fake', id: 'fake-1', name: 'Local editor', contextWindow: 96_000, thinkingLevels: ['off'], thinkingLevel: 'off' }], modelOverrides: {}, agentDir: agentDirOf(ready) },
    })
  }, 30_000)

  test("a saved key lands in its models.json entry, owner-only, keeping the entry's fields, and answers the next chat; removing the entry stops it", async () => {
    const { base } = tempBase()
    writeAgentFile(base, 'models.json', { providers: { fake: fakeEntry() } })
    writeAgentFile(base, 'settings.json', { defaultProvider: 'fake', defaultModel: 'fake-1' })
    const server = await start(base)
    const before = await call(server, 'GET', '/api/settings')
    const beforeChat = await chat(server, 'hello before')
    const saved = await call(server, 'PUT', '/api/settings/providers/fake', { apiKey: key })
    const file = readAgentFile(base, 'models.json')
    const savedChat = await chat(server, 'hello saved')
    const removed = await call(server, 'DELETE', '/api/settings/providers/fake')
    const removedChat = await chat(server, 'hello removed')
    expect(before.body).toMatchObject({ status: 'needs-setup', providers: [{ id: 'fake', key: false }], models: [] })
    expect(beforeChat.refused).toBeString()
    expect(saved).toEqual({
      status: 200,
      body: { provider: 'pi', status: 'ready', model: 'fake/fake-1', providers: [{ id: 'fake', key: true, config: fakeEntry() }], models: [{ provider: 'fake', id: 'fake-1', contextWindow: 128_000, thinkingLevels: ['off'], thinkingLevel: 'off' }], modelOverrides: {}, agentDir: agentDirOf(base) },
    })
    expect(file).toEqual({ providers: { fake: { ...fakeEntry(), apiKey: key } } })
    expect(statSync(join(agentDirOf(base), 'models.json')).mode & 0o777).toBe(0o600)
    expect(savedChat).toEqual({ text: 'ack: hello saved', model: 'fake-1' })
    expect(removed.body).toMatchObject({ status: 'needs-setup', providers: [], models: [], error: noModel(base) })
    expect(readAgentFile(base, 'models.json')).toEqual({ providers: {} })
    expect(removedChat.refused).toBeString()
  }, 60_000)

  test('a provider entry is written from its full JSON, with the key kept out of the editor', async () => {
    const { base } = tempBase()
    const server = await start(base)
    const config = {
      name: 'My gateway',
      baseUrl: 'http://127.0.0.1:9/v1',
      api: 'openai-completions',
      headers: { 'X-Tenant': 'one' },
      compat: { supportsDeveloperRole: false },
      models: [
        { ...fakeModel('m1'), reasoning: true, contextWindow: 96_000 },
        { ...fakeModel('m2') },
      ],
    }
    const created = await call(server, 'PUT', '/api/settings/providers/mine', { config, apiKey: key })
    expect(created.body).toMatchObject({ providers: [{ id: 'mine', key: true, config }] })
    expect(readAgentFile(base, 'models.json')).toHaveProperty('providers.mine', { ...config, apiKey: key })

    const next = { ...config, baseUrl: 'https://gateway.example/v1', api: 'anthropic-messages', models: [config.models[1]] }
    const kept = await call(server, 'PUT', '/api/settings/providers/mine', { config: next })
    expect(kept.body).toMatchObject({ providers: [{ id: 'mine', key: true, config: next }] })
    expect(readAgentFile(base, 'models.json')).toHaveProperty('providers.mine', { ...next, apiKey: key })

    const cleared = await call(server, 'PUT', '/api/settings/providers/mine', { config: {} })
    expect(cleared.body).toMatchObject({ providers: [{ id: 'mine', key: true, config: {} }] })
    expect(readAgentFile(base, 'models.json')).toHaveProperty('providers.mine', { apiKey: key })

    const refused = await call(server, 'PUT', '/api/settings/providers/mine', { config: { apiKey: 'inside-json' } })
    expect(refused.status).toBe(400)
    expect(refused.body.error.message).toContain('API key field')
  }, 30_000)

  test('the top-level model overrides are written and can be cleared', async () => {
    const { base } = tempBase()
    const server = await start(base)
    const overrides = { 'gpt-x': { contextWindow: 200_000, reasoning: true, compat: { supportsDeveloperRole: false } } }
    const saved = await call(server, 'PUT', '/api/settings/model-overrides', { modelOverrides: overrides })
    expect(saved.body).toMatchObject({ modelOverrides: overrides })
    expect(readAgentFile(base, 'models.json')).toEqual({ $schema: 'https://pi.dev/schemas/models.schema.json', providers: {}, modelOverrides: overrides })

    const cleared = await call(server, 'PUT', '/api/settings/model-overrides', { modelOverrides: {} })
    expect(cleared.body).toMatchObject({ modelOverrides: {} })
    expect(readAgentFile(base, 'models.json')).toEqual({ $schema: 'https://pi.dev/schemas/models.schema.json', providers: {} })
  }, 30_000)

  test("the default model is one Pi can use, kept in settings.json beside Pi's other settings, and a new chat starts on it", async () => {
    const { base } = tempBase()
    writeAgentFile(base, 'models.json', { providers: { fake: { ...fakeEntry(['fake-1', 'fake-2']), apiKey: key } } })
    writeAgentFile(base, 'settings.json', { defaultThinkingLevel: 'low' })
    const server = await start(base)
    const before = await call(server, 'GET', '/api/settings')
    const chosen = await call(server, 'PUT', '/api/settings/model', { provider: 'fake', model: 'fake-2' })
    const refused = await call(server, 'PUT', '/api/settings/model', { provider: 'fake', model: 'fake-3' })
    const reply = await chat(server, 'which model')
    const used = requests.at(-1)?.model
    expect(before.body).toMatchObject({ status: 'ready', models: [{ provider: 'fake', id: 'fake-1' }, { provider: 'fake', id: 'fake-2' }] })
    expect(chosen.body).toMatchObject({ status: 'ready', model: 'fake/fake-2' })
    expect(readAgentFile(base, 'settings.json')).toEqual({ defaultThinkingLevel: 'low', defaultProvider: 'fake', defaultModel: 'fake-2' })
    expect(refused).toEqual({ status: 400, body: { error: { code: 'invalid-settings', message: 'Pi cannot use fake/fake-3; choose one of the models it lists.' } } })
    expect(reply).toEqual({ text: 'ack: which model', model: 'fake-2' })
    expect(used).toBe('fake-2')
  }, 60_000)

  test("a thinking level saved with the default model is the one that model's new chats start at, kept in settings.json", async () => {
    const { base } = tempBase()
    const thinker = { ...fakeModel('fake-thinker'), reasoning: true }
    writeAgentFile(base, 'models.json', { providers: { fake: { ...fakeEntry(), apiKey: key, models: [thinker] } } })
    writeAgentFile(base, 'settings.json', { defaultProvider: 'fake', defaultModel: 'fake-thinker' })
    const server = await start(base)
    const before = await call(server, 'GET', '/api/settings')
    const levels: Array<string> = before.body.models[0].thinkingLevels
    const saved = await call(server, 'PUT', '/api/settings/model', { provider: 'fake', model: 'fake-thinker', thinking: 'high' })
    const started = await server.snapshot(await server.session())
    const restarted = await start(base)
    const after = await call(restarted, 'GET', '/api/settings')
    expect(levels).toEqual(['off', 'minimal', 'low', 'medium', 'high'])
    expect(before.body.models[0].thinkingLevel).toBe('medium')
    expect(saved.body.models[0].thinkingLevel).toBe('high')
    expect(readAgentFile(base, 'settings.json')).toEqual({ defaultProvider: 'fake', defaultModel: 'fake-thinker', modelThinkingLevels: { 'fake/fake-thinker': 'high' } })
    expect(started.view.state.thinkingLevel).toBe('high')
    expect(after.body.models[0].thinkingLevel).toBe('high')
    expect(await call(server, 'PUT', '/api/settings/model', { provider: 'fake', model: 'fake-thinker', thinking: 'max' })).toEqual({
      status: 400,
      body: { error: { code: 'invalid-settings', message: `Choose a thinking level Pi offers this model: ${levels.join(', ')}.` } },
    })
    expect(await call(server, 'PUT', '/api/settings/model', { provider: 'fake', model: 'fake-thinker', thinking: 3 })).toEqual({
      status: 400,
      body: { error: { code: 'invalid-settings', message: '"thinking" must be a string.' } },
    })
  }, 60_000)

  test("the composer's model switch changes the model Pi calls for that session only; a model Pi lacks sends nothing", async () => {
    const { base } = tempBase()
    writeAgentFile(base, 'models.json', { providers: { fake: { ...fakeEntry(['family/one', 'family/two']), apiKey: key } } })
    writeAgentFile(base, 'settings.json', { defaultProvider: 'fake', defaultModel: 'family/one' })
    const server = await start(base)
    const a = await server.session()
    const switched = await call(server, 'POST', `/api/sessions/${a}/model`, { provider: 'fake', id: 'family/two' })
    const onA = await chat(server, 'Hello.', a)
    const usedOnA = requests.at(-1)?.model
    const onB = await chat(server, 'Hello.')
    const usedOnB = requests.at(-1)?.model
    const before = requests.length
    const refused = await call(server, 'POST', `/api/sessions/${a}/model`, { provider: 'fake', id: 'gone' })
    expect(switched.body.state.model).toEqual({ provider: 'fake', id: 'family/two' })
    expect([onA, usedOnA, onB, usedOnB]).toEqual([{ text: 'ack: Hello.', model: 'family/two' }, 'family/two', { text: 'ack: Hello.', model: 'family/one' }, 'family/one'])
    expect(readAgentFile(base, 'settings.json')).toMatchObject({ defaultModel: 'family/one' })
    expect(refused.status).toBe(409)
    expect(requests.length).toBe(before)
  }, 60_000)

  test('bad input answers 400 without echoing a key; a models.json the server cannot parse answers 409 and stays as it is', async () => {
    const { base } = tempBase()
    const server = await start(base)
    const refused = [
      await call(server, 'PUT', '/api/settings/providers/no%20such!', { apiKey: key }),
      await call(server, 'PUT', '/api/settings/providers/fake', { apiKey: ` ${key}` }),
      await call(server, 'PUT', '/api/settings/providers/fake', { apiKey: 42 }),
      await call(server, 'PUT', '/api/settings/providers/fake', `{"apiKey": "${key}"`),
      await call(server, 'DELETE', '/api/settings/providers/fake'),
      await call(server, 'PUT', '/api/settings/model', { provider: 'fake' }),
    ]
    const broken = `{"providers": {"anthropic": {"apiKey": "${otherKey}"`
    writeAgentFile(base, 'models.json', broken)
    const conflict = await call(server, 'PUT', '/api/settings/providers/fake', { apiKey: key })
    const view = await call(server, 'GET', '/api/settings')
    for (const response of refused) {
      expect(response).toMatchObject({ status: 400, body: { error: { code: 'invalid-settings' } } })
    }
    expect(refused[1].body.error.message).toBe('"apiKey" must be 1 to 4096 printable characters, with no space at either end.')
    expect(refused[4].body.error.message).toBe(`${join(agentDirOf(base), 'models.json')} has no provider fake.`)
    expect(conflict).toEqual({ status: 409, body: { error: { code: 'invalid-settings-file', message: `${join(agentDirOf(base), 'models.json')} is not valid JSON; fix it or remove it.` } } })
    expect(readFileSync(join(agentDirOf(base), 'models.json'), 'utf8')).toBe(broken)
    expect(view.body).toMatchObject({ status: 'needs-setup', providers: [], error: `${join(agentDirOf(base), 'models.json')} is not valid JSON; fix it or remove it; ${noModel(base)}` })
  })

  test('the key routes refuse a query string with 400 credentials-in-url, never echo it, and change nothing', async () => {
    const { base } = tempBase()
    const server = await start(base)
    const put = await call(server, 'PUT', `/api/settings/providers/fake?apiKey=${key}`, { apiKey: key })
    const remove = await call(server, 'DELETE', `/api/settings/providers/fake?apiKey=${key}`)
    for (const response of [put, remove]) {
      expect(response).toMatchObject({ status: 400, body: { error: { code: 'credentials-in-url' } } })
    }
    expect(existsSync(join(agentDirOf(base), 'models.json'))).toBe(false)
  })
})

const saved = (provider: string, model: string | undefined, credentials: Record<string, string>) =>
  JSON.stringify({ version: 1, provider, ...(model && { model }), credentials: Object.fromEntries(Object.entries(credentials).map(([id, value]) => [id, { auth: 'api-key', value }])) })

describe('settings saved before Pi files', () => {
  test("the owner's saved settings become models.json and settings.json once, and the row goes", async () => {
    const { base } = tempBase()
    const first = await start(base, {})
    const db = new Database(join(base, 'data', 'bangent.sqlite'))
    db.query('INSERT INTO user_settings (user_id, body, updated_at) VALUES (?, ?, 1)').run(first.ownerId, saved('deepseek', 'deepseek-flash', { deepseek: key, anthropic: otherKey }))
    db.close()
    await first.close()
    booted.splice(booted.indexOf(first), 1)
    const second = await start(base, {})
    const rows = new Database(join(base, 'data', 'bangent.sqlite'), { readonly: true }).query('SELECT user_id FROM user_settings').all()
    expect(second.logs[0]).toBe(`bangent settings: moved the account settings in the database to ${join(agentDirOf(base), 'models.json')} and ${join(agentDirOf(base), 'settings.json')}`)
    expect(readAgentFile(base, 'models.json')).toEqual({ $schema: 'https://pi.dev/schemas/models.schema.json', providers: { deepseek: { apiKey: key }, anthropic: { apiKey: otherKey } } })
    expect(readAgentFile(base, 'settings.json')).toEqual({ $schema: 'https://pi.dev/schemas/settings.schema.json', defaultProvider: 'deepseek', defaultModel: 'deepseek-flash' })
    expect(statSync(join(agentDirOf(base), 'models.json')).mode & 0o777).toBe(0o600)
    expect(rows).toEqual([])
  })

  test('the pre-account settings.json moves the same way and is deleted; nothing moves over an existing models.json', async () => {
    const { base } = tempBase()
    mkdirSync(join(base, 'data'), { recursive: true })
    writeFileSync(join(base, 'data', 'settings.json'), saved('fake', undefined, { openai: key }))
    const server = await start(base, {})
    expect(server.logs[0]).toBe(`bangent settings: moved ${join(base, 'data', 'settings.json')} to ${join(agentDirOf(base), 'models.json')}`)
    expect(readAgentFile(base, 'models.json')).toHaveProperty('providers', { openai: { apiKey: key } })
    expect(existsSync(join(agentDirOf(base), 'settings.json'))).toBe(false)
    expect(existsSync(join(base, 'data', 'settings.json'))).toBe(false)

    const { base: kept } = tempBase()
    mkdirSync(join(kept, 'data'), { recursive: true })
    writeFileSync(join(kept, 'data', 'settings.json'), saved('openai', 'gpt-5.5', { openai: key }))
    writeAgentFile(kept, 'models.json', { providers: {} })
    const keptServer = await start(kept, {})
    expect(keptServer.logs[0]).toBe(`bangent settings: ${join(kept, 'data', 'settings.json')} not moved, ${join(agentDirOf(kept), 'models.json')} already exists`)
    expect(readAgentFile(kept, 'models.json')).toEqual({ providers: {} })
    expect(existsSync(join(kept, 'data', 'settings.json'))).toBe(true)
  })
})
