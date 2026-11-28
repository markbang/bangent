import { afterAll, afterEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { PiProvider } from '../../server/pi'
import { boot, type Booted, readChunks, textOfChunks } from '../local/helpers'
import { startFakeProvider } from '../pi/helpers'
import { cleanup, tempBase } from '../runtime/helpers'

const dummy = 'test-hot-reload-not-a-key-0123456789'
const fake = startFakeProvider()
const booted: Booted[] = []
afterEach(async () => {
  for (const server of booted.splice(0)) await server.close()
  await cleanup()
})
afterAll(() => fake.stop())

/** Pi runs the local fake model instead of the selected one; the selected provider's credential still reaches Pi's environment. */
function onFakeModel(selected: { provider: string; model: string; variables: string[] }[]) {
  return (provider: PiProvider): PiProvider => {
    selected.push({ provider: provider.provider, model: provider.model, variables: Object.keys(provider.env ?? {}) })
    return { ...fake.provider, env: { ...fake.provider.env, ...provider.env } }
  }
}

async function start(base: string, pi: ReturnType<typeof onFakeModel>): Promise<Booted> {
  const server = await boot(base, { env: { BANGENT_PROVIDER: 'pi' }, pi })
  booted.push(server)
  return server
}

async function call(server: Booted, method: string, path: string, body?: unknown) {
  const response = await server.app.fetch(
    new Request(`http://localhost${path}`, { method, ...(body !== undefined && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) }),
  )
  return (await response.json()) as Record<string, unknown>
}

async function chat(server: Booted, chatId: string, text: string) {
  const streamed = await readChunks(await server.chat(chatId, text))
  return { errors: streamed.chunks.filter((c) => c.type === 'error'), text: textOfChunks(streamed.chunks), last: streamed.chunks.at(-1) }
}

describe('settings apply without a restart', () => {
  test('no credential errors; a saved one answers the next chat; removing it errors again; a restart keeps the saved setting', async () => {
    const { base } = tempBase()
    const selected: { provider: string; model: string; variables: string[] }[] = []
    const server = await start(base, onFakeModel(selected))
    const session = server.sessions.create()

    const unconfigured = await chat(server, session.id, 'Before.')
    const saved = await call(server, 'PUT', '/api/settings', { provider: 'anthropic', model: 'claude-sonnet-5-5', auth: 'subscription-token', credential: dummy })
    const answered = await chat(server, session.id, 'After saving.')
    const workspace = server.workspace(session.id)
    const switched = await call(server, 'PUT', '/api/settings', { provider: 'openrouter', model: 'openai/gpt-5.5', credential: dummy })
    const answeredAgain = await chat(server, session.id, 'After switching.')
    const removed = await call(server, 'DELETE', '/api/settings/credential')
    const afterRemove = await chat(server, session.id, 'After removing.')
    await call(server, 'PUT', '/api/settings', { provider: 'anthropic', model: 'claude-sonnet-5-5', auth: 'subscription-token', credential: dummy })
    await server.close()

    const restarted = await start(base, onFakeModel(selected))
    const afterRestart = await call(restarted, 'GET', '/api/settings')
    const resumed = await chat(restarted, session.id, 'After restart.')
    const path = join(base, 'data', 'bangent.sqlite')
    const row = new Database(path, { readonly: true }).query<{ body: string }, [string]>('SELECT body FROM user_settings WHERE user_id = ?').get(restarted.ownerId)!
    const file = { mode: (statSync(path).mode & 0o777).toString(8), keys: Object.keys(JSON.parse(row.body)) }

    await restarted.close()
    const files = readdirSync(base, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name))
    const holding = files.filter((file) => readFileSync(file).includes(dummy))

    const record = { unconfigured, saved, answered, switched, answeredAgain, removed, afterRemove, afterRestart, resumed, selected, file, logs: [...server.logs, ...restarted.logs] }
    console.log(`settings-evidence hot-reload: ${JSON.stringify(record)}`)
    expect(JSON.stringify(record)).not.toContain(dummy)
    expect(JSON.stringify(fake.requests)).not.toContain(dummy)

    expect(unconfigured.errors).toEqual([{ type: 'error', errorText: 'Pi is unavailable: no Anthropic credential is configured: set ANTHROPIC_API_KEY, ANTHROPIC_OAUTH_TOKEN (from `claude setup-token`) or ANTHROPIC_AUTH_TOKEN, or set BANGENT_PI_AGENT_DIR to a Pi agent directory with a login (`pi auth login anthropic`)' }])
    expect(unconfigured.text).toBe('')
    expect(saved).toEqual({ provider: 'anthropic', model: 'claude-sonnet-5-5', auth: 'subscription-token', configured: true, source: 'settings' })
    expect(answered).toEqual({ errors: [], text: 'ack: After saving.', last: { type: 'finish', finishReason: 'stop' } })
    expect(switched).toMatchObject({ provider: 'openrouter', model: 'openai/gpt-5.5', source: 'settings' })
    expect(answeredAgain.text).toBe('ack: After switching.')
    expect(removed).toMatchObject({ provider: 'openrouter', configured: false, source: 'none', error: 'no OpenRouter credential is configured: paste one in Settings or set OPENROUTER_API_KEY' })
    expect(afterRemove).toEqual({ errors: [{ type: 'error', errorText: 'Pi is unavailable: no OpenRouter credential is configured: paste one in Settings or set OPENROUTER_API_KEY' }], text: '', last: { type: 'error', errorText: expect.any(String) } })
    expect(afterRestart).toEqual(saved)
    expect(resumed.text).toBe('ack: After restart.')
    expect(selected).toEqual([
      { provider: 'anthropic', model: 'claude-sonnet-5-5', variables: ['ANTHROPIC_OAUTH_TOKEN'] },
      { provider: 'openrouter', model: 'openai/gpt-5.5', variables: ['OPENROUTER_API_KEY'] },
      { provider: 'anthropic', model: 'claude-sonnet-5-5', variables: ['ANTHROPIC_OAUTH_TOKEN'] },
      { provider: 'anthropic', model: 'claude-sonnet-5-5', variables: ['ANTHROPIC_OAUTH_TOKEN'] },
    ])
    expect(file).toEqual({ mode: '600', keys: ['version', 'provider', 'model', 'credentials'] })
    expect(path.startsWith(workspace)).toBe(false)
    expect(files.length).toBeGreaterThan(5)
    expect(holding).toEqual([path])
  }, 90_000)
})
