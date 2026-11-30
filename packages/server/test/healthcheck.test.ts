import { afterAll, afterEach, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { healthOf } from '../../agent/src/health'
import { probe } from '../../../scripts/healthcheck'
import { FakeProvider } from '../../agent/src/fake/fake-openai'
import { agentDirOf, boot, cleanup, put, tempBase } from './helpers';
import type { Booted } from './helpers';

const fake = new FakeProvider()
const fakeUrl = fake.start()
const booted: Array<Booted> = []
afterEach(async () => {
  for (const server of booted.splice(0)) {await server.close()}
  cleanup()
})
afterAll(() => fake.stop())

/** The probe as the container runs it, with no session cookie, against `/api/health`; `line` is the server's own verdict. */
async function healthOn(base: string, env: Record<string, string>) {
  const server = await boot(base, { env })
  booted.push(server)
  const probed = await probe('http://127.0.0.1:3000', (request) => server.api.fetch(request))
  return { healthy: probed.healthy, probe: probed.line, line: healthOf(server.pi.config).line }
}

describe('deploy health probe on the public GET /api/health', () => {
  test('answers only { ok } without a session, and /api/config stays protected', async () => {
    const server = await boot(tempBase())
    booted.push(server)
    const health = await server.api.fetch(new Request('http://127.0.0.1:3000/api/health'))
    const config = await server.api.fetch(new Request('http://127.0.0.1:3000/api/config'))
    expect([health.status, await health.json()]).toEqual([200, { ok: true }])
    expect(config.status).toBe(401)
  })

  test('Pi on the stub model is healthy', async () => {
    expect(await healthOn(tempBase(), {})).toEqual({ healthy: true, probe: 'healthy', line: 'healthy: fake, model fake/fake-1' })
  })

  test('Pi with a model is healthy and names the model, never a key', async () => {
    const base = tempBase()
    put(join(agentDirOf(base), 'models.json'), { providers: { fake: { baseUrl: fakeUrl, api: 'openai-completions', apiKey: 'local-fake-not-a-secret', models: [{ id: 'fake-1', name: 'fake-1', reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128_000, maxTokens: 4096 }] } } })
    put(join(agentDirOf(base), 'settings.json'), { defaultProvider: 'fake', defaultModel: 'fake-1' })
    const health = await healthOn(base, { BANGENT_PROVIDER: 'pi' })
    expect(health).toEqual({ healthy: true, probe: 'healthy', line: 'healthy: pi, model fake/fake-1' })
    expect(JSON.stringify(health)).not.toContain('local-fake-not-a-secret')
  })

  test('Pi without a model is healthy as needs-setup with the reason, so /settings stays reachable', async () => {
    const base = tempBase()
    expect(await healthOn(base, { BANGENT_PROVIDER: 'pi' })).toEqual({
      healthy: true,
      probe: 'healthy',
      line: `needs-setup: Pi has no model: no model is available: add a provider and its key in Settings or in ${join(agentDirOf(base), 'models.json')}`,
    })
  })

  test('Pi that cannot start at all is unhealthy, with the reason', () => {
    const config = { provider: 'pi', requestedProvider: 'pi', status: 'unavailable', error: 'installed Pi is 1.7.0; bangent is pinned to 1.6.1', agentDir: '/a', workspaceRoot: '/w', workspaceRootSource: 'env' } as const
    expect(healthOf(config)).toEqual({ healthy: false, line: 'unhealthy: Pi is unavailable: installed Pi is 1.7.0; bangent is pinned to 1.6.1' })
  })

  test('a server that does not answer is unhealthy', async () => {
    const health = await probe('http://127.0.0.1:9', () => Promise.reject(new Error('connection refused')))
    expect(health).toEqual({ healthy: false, line: 'unhealthy: GET http://127.0.0.1:9/api/health failed: connection refused' })
  })
})
