import { afterEach, describe, expect, test } from 'bun:test'
import { healthOf, probe } from '../../../scripts/healthcheck'
import { noCredential } from '../server/local/provider'
import { boot, type Booted } from './local/helpers'
import { cleanup, tempBase } from './runtime/helpers'

const booted: Booted[] = []
afterEach(async () => {
  for (const server of booted.splice(0)) await server.close()
  await cleanup()
})

/** The probe as the container runs it, with no session cookie, against `/api/health`; `line` is the server's own verdict. */
async function probeOf(server: Booted) {
  const probed = await probe('http://127.0.0.1:3000', (request) => server.api.fetch(request))
  return { healthy: probed.healthy, probe: probed.line, line: healthOf(server.local.config).line }
}

async function healthWith(env: Record<string, string>) {
  const server = await boot(tempBase().base, { env })
  booted.push(server)
  const health = await probeOf(server)
  return { healthy: health.healthy, line: health.line, probe: health.probe }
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
    expect(await healthWith({})).toEqual({ healthy: true, probe: 'healthy', line: 'healthy: provider fake' })
  })

  test('pi with a credential is healthy, names the source and never its value', async () => {
    const health = await healthWith({ BANGENT_PROVIDER: 'pi', ANTHROPIC_OAUTH_TOKEN: 'test-oat-not-a-token' })
    expect(health).toEqual({ healthy: true, probe: 'healthy', line: 'healthy: provider pi, credential from ANTHROPIC_OAUTH_TOKEN' })
    expect(health.line).not.toContain('test-oat-not-a-token')
  })

  test('a credential saved in settings is healthy and named as settings, never by its value', async () => {
    const server = await boot(tempBase().base, { env: { BANGENT_PROVIDER: 'pi' } })
    booted.push(server)
    const before = await probeOf(server)
    await server.app.fetch(
      new Request('http://localhost/api/settings', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ provider: 'anthropic', auth: 'api-key', credential: 'test-settings-not-a-key' }) }),
    )
    const after = await probeOf(server)
    expect(before).toEqual({ healthy: true, probe: 'healthy', line: `needs-setup: provider pi has no credential: ${noCredential}` })
    expect(after).toEqual({ healthy: true, probe: 'healthy', line: 'healthy: provider pi, credential from settings' })
  })

  test('pi without any credential is healthy as needs-setup with the reason, so /settings stays reachable', async () => {
    expect(await healthWith({ BANGENT_PROVIDER: 'pi' })).toEqual({ healthy: true, probe: 'healthy', line: `needs-setup: provider pi has no credential: ${noCredential}` })
  })

  test('a failed run of a configured pi stays healthy and names the last error', () => {
    const config = { provider: 'pi', requestedProvider: 'pi', configured: true, credential: 'ANTHROPIC_API_KEY', credentialSource: 'environment', error: '401 invalid x-api-key', workspaceRoot: '/w', workspaceRootSource: 'env' } as const
    expect(healthOf(config)).toEqual({ healthy: true, line: 'healthy: provider pi, credential from ANTHROPIC_API_KEY; last error: 401 invalid x-api-key' })
  })

  test('pi with an unusable setting is unhealthy even when a key is set, and the key is not printed', async () => {
    const health = await healthWith({ BANGENT_PROVIDER: 'pi', ANTHROPIC_API_KEY: 'test-not-a-key', BANGENT_PI_MODEL: 'no such model' })
    expect(health.healthy).toBe(false)
    expect(health.probe).toBe('unhealthy: GET http://127.0.0.1:3000/api/health answered 503')
    expect(health.line).toStartWith('unhealthy: provider pi is unavailable: BANGENT_PI_MODEL must match')
    expect(health.line).not.toContain('test-not-a-key')
  })

  test('a server that does not answer is unhealthy', async () => {
    const health = await probe('http://127.0.0.1:9', () => Promise.reject(new Error('connection refused')))
    expect(health).toEqual({ healthy: false, line: 'unhealthy: GET http://127.0.0.1:9/api/health failed: connection refused' })
  })
})
