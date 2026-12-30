import { join } from 'node:path'
import type { APIRequestContext } from '@playwright/test'
import type { Counts } from './gateway'
import { object, requireThat, route } from './text'

// Import before launching Chromium: the browser must not inherit control of the send budget.
const unix = process.env.LIVE_CONTROL_SOCKET
const key = process.env.LIVE_DRIVER_KEY
delete process.env.LIVE_CONTROL_SOCKET
delete process.env.LIVE_DRIVER_KEY

function isCounts(value: unknown): value is Counts {
  return object(value) && typeof value.failed === 'boolean' && typeof value.armed === 'boolean' &&
    [value.attempts, value.reserved, value.sdkCalls, value.fetchAttempts, value.posts, value.metas, value.completed, value.catalog].every(n => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0)
}

async function command(action: 'arm' | 'ready' | 'counts'): Promise<Counts> {
  requireThat(!!unix && !!key, 'missing-supervisor')
  const response = await fetch(`http://localhost/${action}`, {
    unix, method: 'POST', headers: { authorization: `Bearer ${key}` }, redirect: 'error', signal: AbortSignal.timeout(20_000),
  })
  requireThat(response.ok, 'control-rejected')
  const value: unknown = await response.json()
  requireThat(isCounts(value) && !value.failed, 'control-counts')
  return value
}

export const arm = () => command('arm')
export const counts = () => command('counts')

export async function setupOwner(api: APIRequestContext) {
  const origin = process.env.BANGENT_BASE_URL
  requireThat(!!origin && new URL(origin).origin === origin && /^http:\/\/127\.0\.0\.1:\d+$/.test(origin) && !!unix, 'web-origin')
  const root = join(unix, '..')
  const setup = await api.post(`${origin}/api/auth/setup`, { maxRedirects: 0, headers: { origin },
    data: { email: `${crypto.randomUUID()}@example.test`, password: crypto.randomUUID() } })
  requireThat(setup.status() === 201, 'setup')
  const response = await api.get(`${origin}/api/config`, { maxRedirects: 0 })
  const config: unknown = await response.json()
  requireThat(response.ok() && object(config) && config.provider === 'pi' && config.requestedProvider === 'pi' &&
    config.status === 'ready' && config.model === route && !config.error && config.workspaceRootSource === 'env' &&
    config.agentDir === join(root, 'pi') && config.workspaceRoot === join(root, 'workspace'), 'pi-unavailable')
}

export async function signIn(api: APIRequestContext) {
  await setupOwner(api)
  await command('ready')
}
