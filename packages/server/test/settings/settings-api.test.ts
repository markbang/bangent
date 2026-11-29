import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { agentDirOf, boot, type Booted, readChunks, textOfChunks } from '../local/helpers'
import { fakeModelsJson, startFakeProvider } from '../pi/helpers'
import { cleanup, tempBase } from '../runtime/helpers'

const key = 'test-settings-not-a-key-0123456789'
const otherKey = 'test-settings-oat-not-a-token-5555'
const secrets = [key, otherKey]
const fake = startFakeProvider()

const booted: Booted[] = []
/** Every response body, log line and console line of the test, to check that no key reaches any of them. */
let output: string[] = []
let spies: { mockRestore(): void }[] = []

beforeEach(() => {
  output = []
  spies = (['log', 'error', 'warn'] as const).map((level) => spyOn(console, level).mockImplementation((...args: unknown[]) => void output.push(args.map(String).join(' '))))
})

afterEach(async () => {
  for (const server of booted.splice(0)) {
    output.push(...server.logs)
    await server.close()
  }
  for (const spy of spies) spy.mockRestore()
  for (const secret of secrets) expect(output.join('\n')).not.toContain(secret)
  await cleanup()
})
afterAll(() => fake.stop())

async function start(base: string, env: Record<string, string> = { BANGENT_PROVIDER: 'pi' }): Promise<Booted> {
  const server = await boot(base, { env })
  booted.push(server)
  return server
}

async function call(server: Booted, method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const init = body === undefined ? { method } : { method, headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) }
  const response = await server.app.fetch(new Request(`http://localhost${path}`, init))
  const text = await response.text()
  output.push(text)
  return { status: response.status, body: JSON.parse(text) }
}

async function chat(server: Booted, text: string) {
  const streamed = await readChunks(await server.chat(server.sessions.create().id, text))
  output.push(JSON.stringify(streamed.chunks))
  return { errors: streamed.chunks.filter((c) => c.type === 'error').map((c) => (c as { errorText: string }).errorText), text: textOfChunks(streamed.chunks) }
}

/** Writes one of Pi's files, as a person or the agent would. */
function writeAgentFile(base: string, name: string, value: unknown) {
  mkdirSync(agentDirOf(base), { recursive: true })
  writeFileSync(join(agentDirOf(base), name), typeof value === 'string' ? value : JSON.stringify(value))
}

const readAgentFile = (base: string, name: string) => JSON.parse(readFileSync(join(agentDirOf(base), name), 'utf8'))
const keyless = (models?: string[]) => ({ providers: { fake: { ...fakeModelsJson(fake.url, models).providers.fake, apiKey: undefined } } })
const noModel = (base: string) => `no model is available: add a provider and its key in Settings or in ${join(agentDirOf(base), 'models.json')}`
const evidence = (name: string, value: unknown) => console.info(`settings-evidence ${name}: ${JSON.stringify(value)}`)

describe('settings API on Pi files', () => {
  test('GET /api/settings answers what Pi makes of its files and never a key; the fake provider lists the files only', async () => {
    const { base: empty } = tempBase()
    const unset = await call(await start(empty), 'GET', '/api/settings')
    const { base: ready } = tempBase()
    const definition = fakeModelsJson(fake.url).providers.fake
    writeAgentFile(ready, 'models.json', { providers: { fake: { ...definition, apiKey: key, models: [{ ...definition.models[0], name: 'Local editor', contextWindow: 96000 }] } } })
    writeAgentFile(ready, 'settings.json', { defaultProvider: 'fake', defaultModel: 'fake-1' })
    const configured = await call(await start(ready), 'GET', '/api/settings')
    const { base: stub } = tempBase()
    writeAgentFile(stub, 'models.json', { providers: { fake: { ...fakeModelsJson(fake.url).providers.fake, apiKey: key } } })
    const fakeView = await call(await start(stub, {}), 'GET', '/api/settings')
    evidence('views', { unset, configured, fakeView })
    expect(unset).toEqual({ status: 200, body: { provider: 'pi', status: 'needs-setup', model: null, providers: [], models: [], agentDir: agentDirOf(empty), error: noModel(empty) } })
    expect(configured).toEqual({
      status: 200,
      body: { provider: 'pi', status: 'ready', model: 'fake/fake-1', providers: [{ id: 'fake', key: true }], models: [{ provider: 'fake', id: 'fake-1', name: 'Local editor', contextWindow: 96000 }], agentDir: agentDirOf(ready) },
    })
    expect(fakeView).toEqual({ status: 200, body: { provider: 'fake', status: 'ready', model: null, providers: [{ id: 'fake', key: true }], models: [], agentDir: agentDirOf(stub) } })
  })

  test("a saved key lands in its models.json entry, owner-only, keeping the entry's fields, and answers the next chat; removing the entry stops it", async () => {
    const { base } = tempBase()
    writeAgentFile(base, 'models.json', keyless())
    writeAgentFile(base, 'settings.json', { defaultProvider: 'fake', defaultModel: 'fake-1' })
    const server = await start(base)
    const before = await call(server, 'GET', '/api/settings')
    const beforeChat = await chat(server, 'hello before')
    const saved = await call(server, 'PUT', '/api/settings/providers/fake', { apiKey: key })
    const file = readAgentFile(base, 'models.json')
    const savedChat = await chat(server, 'hello saved')
    const removed = await call(server, 'DELETE', '/api/settings/providers/fake')
    const removedChat = await chat(server, 'hello removed')
    evidence('save-remove', { before, beforeChat, saved, savedChat, removed, removedChat })
    expect(before.body).toMatchObject({ status: 'needs-setup', providers: [{ id: 'fake', key: false }], models: [] })
    expect(beforeChat).toEqual({ errors: [`Pi has no model: ${noModel(base)}`], text: '' })
    expect(saved).toEqual({
      status: 200,
      body: { provider: 'pi', status: 'ready', model: 'fake/fake-1', providers: [{ id: 'fake', key: true }], models: [{ provider: 'fake', id: 'fake-1', contextWindow: 128000 }], agentDir: agentDirOf(base) },
    })
    expect(file).toEqual({ providers: { fake: { ...fakeModelsJson(fake.url).providers.fake, apiKey: key } } })
    expect(statSync(join(agentDirOf(base), 'models.json')).mode & 0o777).toBe(0o600)
    expect(savedChat).toEqual({ errors: [], text: 'ack: hello saved' })
    expect(removed.body).toMatchObject({ status: 'needs-setup', providers: [], models: [], error: noModel(base) })
    expect(readAgentFile(base, 'models.json')).toEqual({ providers: {} })
    expect(removedChat).toEqual({ errors: [`Pi has no model: ${noModel(base)}`], text: '' })
  }, 60_000)

  test("the default model is one Pi can use, kept in settings.json beside Pi's other settings, and a new chat starts on it", async () => {
    const { base } = tempBase()
    writeAgentFile(base, 'models.json', { providers: { fake: { ...fakeModelsJson(fake.url, ['fake-1', 'fake-2']).providers.fake, apiKey: key } } })
    writeAgentFile(base, 'settings.json', { defaultThinkingLevel: 'low' })
    const server = await start(base)
    const before = await call(server, 'GET', '/api/settings')
    const chosen = await call(server, 'PUT', '/api/settings/model', { provider: 'fake', model: 'fake-2' })
    const refused = await call(server, 'PUT', '/api/settings/model', { provider: 'fake', model: 'fake-3' })
    const reply = await chat(server, 'which model')
    const used = fake.requests.at(-1)?.model
    evidence('default-model', { before, chosen, refused, used, settings: readAgentFile(base, 'settings.json') })
    expect(before.body).toMatchObject({ status: 'ready', models: [{ provider: 'fake', id: 'fake-1' }, { provider: 'fake', id: 'fake-2' }] })
    expect(chosen.body).toMatchObject({ status: 'ready', model: 'fake/fake-2' })
    expect(readAgentFile(base, 'settings.json')).toEqual({ defaultThinkingLevel: 'low', defaultProvider: 'fake', defaultModel: 'fake-2' })
    expect(refused).toEqual({ status: 400, body: { error: { code: 'invalid-settings', message: 'Pi cannot use fake/fake-3; choose one of the models it lists.' } } })
    expect(reply).toEqual({ errors: [], text: 'ack: which model' })
    expect(used).toBe('fake-2')
  }, 60_000)

  test('the composer switches the actual upstream model for one chat; a missing model never sends a prompt', async () => {
    const { base } = tempBase()
    const ids = ['family/one', 'family/two']
    writeAgentFile(base, 'models.json', fakeModelsJson(fake.url, ids))
    writeAgentFile(base, 'settings.json', { defaultProvider: 'fake', defaultModel: ids[0] })
    const server = await start(base)
    const a = server.sessions.create().id
    const b = server.sessions.create().id
    const send = async (id: string, model: string) => {
      const res = await server.post('/api/chat', { id, model, messages: [{ id: crypto.randomUUID(), role: 'user', parts: [{ type: 'text', text: 'Hello.' }] }] })
      expect(res.status).toBe(200)
      return (await readChunks(res)).chunks
    }
    for (const [id, choice, upstream] of [[a, 'default', 'family/one'], [a, 'fake/family/two', 'family/two'], [b, 'default', 'family/one'], [a, 'default', 'family/one']] as const) {
      expect(textOfChunks(await send(id, choice))).toBe('ack: Hello.')
      expect(fake.requests.at(-1)?.model).toBe(upstream)
    }
    expect(readAgentFile(base, 'settings.json')).toMatchObject({ defaultModel: 'family/one' })
    const before = fake.requests.length
    expect(await send(a, 'fake/gone')).toContainEqual({ type: 'error', errorText: expect.stringMatching(/no longer available/i) })
    expect(fake.requests.length).toBe(before)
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
    evidence('refused', { refused, conflict, view })
    expect(refused.map((r) => [r.status, r.body.error.code])).toEqual([
      [400, 'invalid-settings'],
      [400, 'invalid-settings'],
      [400, 'invalid-settings'],
      [400, 'invalid-settings'],
      [400, 'invalid-settings'],
      [400, 'invalid-settings'],
    ])
    expect(refused[1]!.body.error.message).toBe('"apiKey" must be 1 to 4096 printable characters, with no space at either end.')
    expect(refused[4]!.body.error.message).toBe(`${join(agentDirOf(base), 'models.json')} has no provider fake.`)
    expect(conflict).toEqual({ status: 409, body: { error: { code: 'invalid-settings-file', message: `${join(agentDirOf(base), 'models.json')} is not valid JSON; fix it or remove it.` } } })
    expect(readFileSync(join(agentDirOf(base), 'models.json'), 'utf8')).toBe(broken)
    expect(view.body).toMatchObject({ status: 'needs-setup', providers: [], error: `${join(agentDirOf(base), 'models.json')} is not valid JSON; fix it or remove it; ${noModel(base)}` })
  })

  test('the key routes refuse a query string with 400 credentials-in-url, never echo it, and change nothing', async () => {
    const { base } = tempBase()
    const server = await start(base)
    const put = await call(server, 'PUT', `/api/settings/providers/fake?apiKey=${key}`, { apiKey: key })
    const remove = await call(server, 'DELETE', `/api/settings/providers/fake?apiKey=${key}`)
    expect([put, remove].map((r) => [r.status, r.body.error.code])).toEqual([
      [400, 'credentials-in-url'],
      [400, 'credentials-in-url'],
    ])
    expect(existsSync(join(agentDirOf(base), 'models.json'))).toBe(false)
  })
})

describe('settings saved before Pi files', () => {
  const saved = (provider: string, model: string | undefined, credentials: Record<string, string>) =>
    JSON.stringify({ version: 1, provider, ...(model && { model }), credentials: Object.fromEntries(Object.entries(credentials).map(([id, value]) => [id, { auth: 'api-key', value }])) })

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
    evidence('moved-row', { logs: second.logs, rows })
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
    expect(readAgentFile(base, 'models.json').providers).toEqual({ openai: { apiKey: key } })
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
