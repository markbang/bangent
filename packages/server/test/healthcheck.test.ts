import { afterAll, afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { healthOf, probe } from '../../../scripts/healthcheck'
import { agentDirOf, boot, type Booted } from './local/helpers'
import { startFakeProvider, writeFakeAgent } from './pi/helpers'
import { cleanup, tempBase } from './runtime/helpers'

const fake = startFakeProvider()
const booted: Booted[] = []
afterEach(async () => {
  for (const server of booted.splice(0)) await server.close()
  await cleanup()
})
afterAll(() => fake.stop())

/** The probe as the container runs it, with no session cookie, against `/api/health`; `line` is the server's own verdict. */
async function probeOf(server: Booted) {
  const probed = await probe('http://127.0.0.1:3000', (request) => server.api.fetch(request))
  return { healthy: probed.healthy, probe: probed.line, line: healthOf(server.local.config).line }
}

async function healthOn(base: string, env: Record<string, string>) {
  const server = await boot(base, { env })
  booted.push(server)
  return probeOf(server)
}

describe('deploy health probe on the public GET /api/health', () => {
  test('answers only { ok } without a session, and /api/config stays protected', async () => {
    const server = await boot(tempBase().base, { env: {} })
    booted.push(server)
    const health = await server.api.fetch(new Request('http://127.0.0.1:3000/api/health'))
    const config = await server.api.fetch(new Request('http://127.0.0.1:3000/api/config'))
    expect([health.status, await health.json()]).toEqual([200, { ok: true }])
    expect(config.status).toBe(401)
  })

  test('the fake provider is healthy', async () => {
    expect(await healthOn(tempBase().base, {})).toEqual({ healthy: true, probe: 'healthy', line: 'healthy: provider fake' })
  })

  test('pi with a model is healthy and names the model, never a key', async () => {
    const { base } = tempBase()
    writeFakeAgent(agentDirOf(base), fake.url)
    const health = await healthOn(base, { BANGENT_PROVIDER: 'pi' })
    expect(health).toEqual({ healthy: true, probe: 'healthy', line: 'healthy: provider pi, model fake/fake-1' })
    expect(JSON.stringify(health)).not.toContain('local-fake-not-a-secret')
  })

  test('pi without a model is healthy as needs-setup with the reason, so /settings stays reachable', async () => {
    const { base } = tempBase()
    expect(await healthOn(base, { BANGENT_PROVIDER: 'pi' })).toEqual({
      healthy: true,
      probe: 'healthy',
      line: `needs-setup: provider pi has no model: no model is available: add a provider and its key in Settings or in ${join(agentDirOf(base), 'models.json')}`,
    })
  })

  test('a failed run of a ready pi stays healthy and names the last error', () => {
    const config = { provider: 'pi', requestedProvider: 'pi', status: 'ready', model: 'anthropic/claude-sonnet-4-5', error: '401 invalid x-api-key', workspaceRoot: '/w', workspaceRootSource: 'env' } as const
    expect(healthOf(config)).toEqual({ healthy: true, line: 'healthy: provider pi, model anthropic/claude-sonnet-4-5; last error: 401 invalid x-api-key' })
  })

  test('pi that cannot start at all is unhealthy, with the reason', async () => {
    const { base } = tempBase()
    const deep = join(base, 'x'.repeat(90))
    mkdirSync(deep)
    const health = await healthOn(deep, { BANGENT_PROVIDER: 'pi' })
    expect(health.healthy).toBe(false)
    expect(health.probe).toBe('unhealthy: GET http://127.0.0.1:3000/api/health answered 503')
    expect(health.line).toStartWith(`unhealthy: provider pi is unavailable: tool socket paths under ${join(deep, 'data', 'rt')} are longer than`)
  })

  test('a server that does not answer is unhealthy', async () => {
    const health = await probe('http://127.0.0.1:9', () => Promise.reject(new Error('connection refused')))
    expect(health).toEqual({ healthy: false, line: 'unhealthy: GET http://127.0.0.1:9/api/health failed: connection refused' })
  })
})
