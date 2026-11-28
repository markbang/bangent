import { afterEach, describe, expect, test } from 'bun:test'
import { probe } from '../../../scripts/healthcheck'
import { noCredential } from '../server/local/provider'
import { boot, type Booted } from './local/helpers'
import { cleanup, tempBase } from './runtime/helpers'

const booted: Booted[] = []
afterEach(async () => {
  for (const server of booted.splice(0)) await server.close()
  await cleanup()
})

async function healthWith(env: Record<string, string>) {
  const server = await boot(tempBase().base, { env })
  booted.push(server)
  return probe('http://127.0.0.1:3000', (request) => server.app.fetch(request))
}

describe('deploy health probe on GET /api/config', () => {
  test('the fake provider is healthy', async () => {
    expect(await healthWith({})).toEqual({ healthy: true, line: 'healthy: provider fake' })
  })

  test('pi with a credential is healthy, names the source and never its value', async () => {
    const health = await healthWith({ BANGENT_PROVIDER: 'pi', ANTHROPIC_OAUTH_TOKEN: 'test-oat-not-a-token' })
    expect(health).toEqual({ healthy: true, line: 'healthy: provider pi, credential from ANTHROPIC_OAUTH_TOKEN' })
    expect(health.line).not.toContain('test-oat-not-a-token')
  })

  test('a credential saved in settings is healthy and named as settings, never by its value', async () => {
    const server = await boot(tempBase().base, { env: { BANGENT_PROVIDER: 'pi' } })
    booted.push(server)
    const before = await probe('http://127.0.0.1:3000', (request) => server.app.fetch(request))
    await server.app.fetch(
      new Request('http://localhost/api/settings', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ provider: 'anthropic', auth: 'api-key', credential: 'test-settings-not-a-key' }) }),
    )
    const after = await probe('http://127.0.0.1:3000', (request) => server.app.fetch(request))
    expect(before).toEqual({ healthy: false, line: `unhealthy: provider pi is unavailable: ${noCredential}` })
    expect(after).toEqual({ healthy: true, line: 'healthy: provider pi, credential from settings' })
  })

  test('pi without a credential is unhealthy with the reason', async () => {
    expect(await healthWith({ BANGENT_PROVIDER: 'pi' })).toEqual({ healthy: false, line: `unhealthy: provider pi is unavailable: ${noCredential}` })
  })

  test('pi with an unusable setting is unhealthy even when a key is set, and the key is not printed', async () => {
    const health = await healthWith({ BANGENT_PROVIDER: 'pi', ANTHROPIC_API_KEY: 'test-not-a-key', BANGENT_PI_MODEL: 'no such model' })
    expect(health.healthy).toBe(false)
    expect(health.line).toStartWith('unhealthy: provider pi is unavailable: BANGENT_PI_MODEL must match')
    expect(health.line).not.toContain('test-not-a-key')
  })

  test('a server that does not answer is unhealthy', async () => {
    const health = await probe('http://127.0.0.1:9', () => Promise.reject(new Error('connection refused')))
    expect(health).toEqual({ healthy: false, line: 'unhealthy: GET http://127.0.0.1:9/api/config failed: connection refused' })
  })
})
