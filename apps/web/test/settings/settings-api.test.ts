import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { noCredential } from '../../server/local/provider'
import type { PiProvider } from '../../server/pi'
import { boot, type Booted, readChunks, textOfChunks } from '../local/helpers'
import { cleanup, tempBase } from '../runtime/helpers'

const settingsKey = 'test-settings-not-a-key-0123456789'
const envKey = 'test-env-not-a-key-9876543210'
const envToken = 'test-env-oat-not-a-token-55555555'
const secrets = [settingsKey, envKey, envToken]

const booted: Booted[] = []
/** Every response body, log line and console line of the test, to check that no credential reaches any of them. */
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

async function start(base: string, options: Parameters<typeof boot>[1] = {}): Promise<Booted> {
  const server = await boot(base, options)
  booted.push(server)
  return server
}

async function call(server: Booted, method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const response = await server.app.fetch(
    new Request(`http://localhost${path}`, { method, ...(body !== undefined && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) }),
  )
  const text = await response.text()
  output.push(text)
  return { status: response.status, body: JSON.parse(text) }
}

async function chat(server: Booted, text: string) {
  const streamed = await readChunks(await server.chat(server.sessions.create().id, text))
  output.push(JSON.stringify(streamed.chunks))
  return { errors: streamed.chunks.filter((c) => c.type === 'error'), text: textOfChunks(streamed.chunks) }
}

const evidence = (name: string, value: unknown) => console.info(`settings-evidence ${name}: ${JSON.stringify(value)}`)

describe('provider catalogue', () => {
  test('GET /api/providers lists Pi provider ids, their auth forms and models, and no environment value', async () => {
    const server = await start(tempBase().base, { env: { ANTHROPIC_API_KEY: envKey } })
    const { status, body } = await call(server, 'GET', '/api/providers')
    evidence('providers', body)
    expect(status).toBe(200)
    expect(body.providers.map((p: { id: string }) => p.id)).toEqual(['anthropic', 'openai', 'google', 'openrouter', 'deepseek', 'fake'])
    expect(body.providers[0]).toEqual({
      id: 'anthropic',
      label: 'Anthropic',
      auth: [
        { id: 'api-key', label: 'API key' },
        { id: 'subscription-token', label: 'Subscription token' },
      ],
      models: ['claude-sonnet-4-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5'],
    })
    expect(body.providers.find((p: { id: string }) => p.id === 'fake')).toEqual({ id: 'fake', label: 'Fake', auth: [], models: [] })
  })
})

describe('settings API', () => {
  test('without settings the environment decides: fake by default, an unconfigured pi is reported and never fake', async () => {
    const plain = await start(tempBase().base)
    const piOnly = await start(tempBase().base, { env: { BANGENT_PROVIDER: 'pi' } })
    const views = { default: await call(plain, 'GET', '/api/settings'), pi: await call(piOnly, 'GET', '/api/settings'), piConfig: await call(piOnly, 'GET', '/api/config') }
    const piChat = await chat(piOnly, 'hello')
    evidence('unconfigured', { ...views, piChat })
    expect(views.default.body).toEqual({ provider: 'fake', model: null, auth: null, configured: true, source: 'none' })
    expect(views.pi.body).toEqual({ provider: 'anthropic', model: 'claude-sonnet-4-5', auth: null, configured: false, source: 'none', error: noCredential })
    expect(views.piConfig.body).toMatchObject({ provider: 'pi', requestedProvider: 'pi', piProvider: 'anthropic', model: 'claude-sonnet-4-5', configured: false, error: noCredential })
    expect(views.piConfig.body).not.toHaveProperty('credentialSource')
    expect(piChat).toEqual({ errors: [{ type: 'error', errorText: `Pi is unavailable: ${noCredential}` }], text: '' })
  })

  test('save fake, save a provider with no credential, save a credential, remove it, reset: each applies to the next chat', async () => {
    const { base } = tempBase()
    const selected: PiProvider[] = []
    const server = await start(base, { pi: (provider) => (selected.push(provider), provider) })

    const fake = await call(server, 'PUT', '/api/settings', { provider: 'fake' })
    const fakeChat = await chat(server, 'hello fake')

    const bare = await call(server, 'PUT', '/api/settings', { provider: 'anthropic', model: 'claude-opus-5-5' })
    const bareConfig = await call(server, 'GET', '/api/config')
    const bareChat = await chat(server, 'hello')

    const keyed = await call(server, 'PUT', '/api/settings', { provider: 'anthropic', model: 'claude-opus-5-5', auth: 'api-key', credential: settingsKey })
    const keyedConfig = await call(server, 'GET', '/api/config')
    const keyedRead = await call(server, 'GET', '/api/settings')

    const removed = await call(server, 'DELETE', '/api/settings/credential')
    const removedChat = await chat(server, 'hello again')

    const reset = await call(server, 'DELETE', '/api/settings')
    const resetChat = await chat(server, 'hello reset')

    evidence('save-sequence', { fake, fakeChat, bare, bareConfig, bareChat, keyed, keyedConfig, keyedRead, removed, removedChat, reset, resetChat })
    expect(fake).toEqual({ status: 200, body: { provider: 'fake', model: null, auth: null, configured: true, source: 'none' } })
    expect(fakeChat.text).toBe('You said: hello fake')

    const unconfigured = 'no Anthropic credential is configured: paste one in Settings or set ANTHROPIC_API_KEY or ANTHROPIC_OAUTH_TOKEN'
    expect(bare).toEqual({ status: 200, body: { provider: 'anthropic', model: 'claude-opus-5-5', auth: null, configured: false, source: 'none', error: unconfigured } })
    expect(bareConfig.body).toMatchObject({ provider: 'pi', requestedProvider: 'pi', model: 'claude-opus-5-5', configured: false, error: unconfigured })
    expect(bareChat).toEqual({ errors: [{ type: 'error', errorText: `Pi is unavailable: ${unconfigured}` }], text: '' })

    expect(keyed).toEqual({ status: 200, body: { provider: 'anthropic', model: 'claude-opus-5-5', auth: 'api-key', configured: true, source: 'settings' } })
    expect(keyedRead.body).toEqual(keyed.body)
    expect(keyedConfig.body).toMatchObject({ provider: 'pi', piProvider: 'anthropic', model: 'claude-opus-5-5', configured: true, credentialSource: 'settings' })
    expect(keyedConfig.body).not.toHaveProperty('credential')
    expect(keyedConfig.body).not.toHaveProperty('error')
    expect(selected).toEqual([{ extensions: [], provider: 'anthropic', model: 'claude-opus-5-5', offline: false, env: { ANTHROPIC_API_KEY: settingsKey } }])
    expect(server.logs.at(-3)).toStartWith('bangent provider: pi (model claude-opus-5-5, credential from settings) (requested=pi, effective=pi);')

    expect(removed.body).toEqual({ provider: 'anthropic', model: 'claude-opus-5-5', auth: null, configured: false, source: 'none', error: unconfigured })
    expect(removedChat).toEqual({ errors: [{ type: 'error', errorText: `Pi is unavailable: ${unconfigured}` }], text: '' })

    expect(reset.body).toEqual({ provider: 'fake', model: null, auth: null, configured: true, source: 'none' })
    expect(resetChat.text).toBe('You said: hello reset')
  })

  test('an environment credential is reported as such; a saved credential wins over it, and removing it returns to the environment', async () => {
    const { base } = tempBase()
    const selected: PiProvider[] = []
    const env = { ANTHROPIC_OAUTH_TOKEN: envToken, OPENAI_API_KEY: envKey }
    const server = await start(base, { env, pi: (provider) => (selected.push(provider), provider) })

    const fromEnv = await call(server, 'PUT', '/api/settings', { provider: 'anthropic' })
    const fromEnvConfig = await call(server, 'GET', '/api/config')
    const openai = await call(server, 'PUT', '/api/settings', { provider: 'openai', model: 'gpt-5.5' })
    const fromSettings = await call(server, 'PUT', '/api/settings', { provider: 'anthropic', auth: 'api-key', credential: settingsKey })
    const fromSettingsConfig = await call(server, 'GET', '/api/config')
    const back = await call(server, 'DELETE', '/api/settings/credential')

    evidence('settings-over-env', { fromEnv, fromEnvConfig, openai, fromSettings, fromSettingsConfig, back, selected: selected.map((p) => ({ provider: p.provider, model: p.model, variables: Object.keys(p.env ?? {}) })) })
    expect(fromEnv.body).toEqual({ provider: 'anthropic', model: 'claude-sonnet-4-5', auth: 'subscription-token', configured: true, source: 'environment' })
    expect(fromEnvConfig.body).toMatchObject({ configured: true, credentialSource: 'environment', credential: 'ANTHROPIC_OAUTH_TOKEN' })
    expect(openai.body).toEqual({ provider: 'openai', model: 'gpt-5.5', auth: 'api-key', configured: true, source: 'environment' })
    expect(fromSettings.body).toEqual({ provider: 'anthropic', model: 'claude-sonnet-4-5', auth: 'api-key', configured: true, source: 'settings' })
    expect(fromSettingsConfig.body).toMatchObject({ configured: true, credentialSource: 'settings' })
    expect(fromSettingsConfig.body).not.toHaveProperty('credential')
    expect(back.body).toEqual(fromEnv.body)
    expect(selected.map((p) => p.env)).toEqual([{ ANTHROPIC_OAUTH_TOKEN: envToken }, { OPENAI_API_KEY: envKey }, { ANTHROPIC_API_KEY: settingsKey }, { ANTHROPIC_OAUTH_TOKEN: envToken }])
  })

  test('bad saves answer 400 without quoting the credential and change nothing', async () => {
    const server = await start(tempBase().base)
    const before = await call(server, 'GET', '/api/settings')
    const refused = [
      await call(server, 'PUT', '/api/settings', { provider: 'e2b' }),
      await call(server, 'PUT', '/api/settings', { provider: 'openai', model: 'claude-opus-5-5', credential: settingsKey }),
      await call(server, 'PUT', '/api/settings', { provider: 'anthropic', credential: settingsKey }),
      await call(server, 'PUT', '/api/settings', { provider: 'anthropic', auth: 'api-key', credential: `${settingsKey}\n` }),
    ]
    const notJson = await server.app.fetch(new Request('http://localhost/api/settings', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: `{"credential":"${settingsKey}"` }))
    const notJsonBody = await notJson.text()
    output.push(notJsonBody)
    evidence('refused', { refused, notJson: [notJson.status, notJsonBody] })
    expect(refused.map((r) => [r.status, r.body.error.code])).toEqual(Array(4).fill([400, 'invalid-settings']))
    expect(notJson.status).toBe(400)
    expect(await call(server, 'GET', '/api/settings')).toEqual(before)
  })

  test('a saved setting stays after a restart on the same data directory, in the owner-only database outside every workspace', async () => {
    const { base } = tempBase()
    const first = await start(base, { pi: (provider) => provider })
    await call(first, 'PUT', '/api/settings', { provider: 'deepseek', model: 'deepseek-flash', credential: settingsKey })
    await first.close()
    const second = await start(base, { pi: (provider) => provider })
    const view = await call(second, 'GET', '/api/settings')
    const config = await call(second, 'GET', '/api/config')
    const path = join(base, 'data', 'bangent.sqlite')
    const stat = await Bun.file(path).stat()
    const rows = new Database(path, { readonly: true }).query<{ user_id: string }, []>('SELECT user_id FROM user_settings').all()
    evidence('restart', { view, config, path, mode: (stat.mode & 0o777).toString(8), rows })
    expect(rows).toEqual([{ user_id: second.ownerId }])
    expect(existsSync(join(base, 'data', 'settings.json'))).toBe(false)
    expect(view.body).toEqual({ provider: 'deepseek', model: 'deepseek-flash', auth: 'api-key', configured: true, source: 'settings' })
    expect(config.body).toMatchObject({ provider: 'pi', piProvider: 'deepseek', model: 'deepseek-flash', credentialSource: 'settings' })
    expect(stat.mode & 0o777).toBe(0o600)
    expect(path.startsWith(join(base, 'workspaces'))).toBe(false)
  })
})

describe('no credential through the URL', () => {
  test('PUT and both DELETE settings routes refuse a query string with 400 credentials-in-url, never echo it, and change nothing', async () => {
    const server = await start(tempBase().base, { pi: (provider) => provider })
    const saved = await call(server, 'PUT', '/api/settings', { provider: 'deepseek', model: 'deepseek-flash', credential: settingsKey })
    const refused = {
      put: await call(server, 'PUT', '/api/settings?credential=test-not-a-key', { provider: 'openai', credential: 'x-other-not-a-key' }),
      removeCredential: await call(server, 'DELETE', '/api/settings/credential?credential=test-not-a-key'),
      reset: await call(server, 'DELETE', '/api/settings?credential=test-not-a-key'),
    }
    const after = await call(server, 'GET', '/api/settings')
    evidence('credentials-in-url', { refused, after })
    const expected = { status: 400, body: { error: { code: 'credentials-in-url', message: 'Send credentials in the JSON body; this route takes no query string.' } } }
    expect(refused).toEqual({ put: expected, removeCredential: expected, reset: expected })
    expect(JSON.stringify(refused)).not.toContain('test-not-a-key')
    expect(after).toEqual(saved)
    expect(after.body).toEqual({ provider: 'deepseek', model: 'deepseek-flash', auth: 'api-key', configured: true, source: 'settings' })
    expect((await call(server, 'DELETE', '/api/settings/credential')).body).toMatchObject({ provider: 'deepseek', source: 'none' })
    expect((await call(server, 'DELETE', '/api/settings')).body).toMatchObject({ provider: 'fake', source: 'none' })
  })
})
