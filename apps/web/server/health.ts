import type { ServerConfig } from './local/provider'

export type Health = { healthy: boolean; line: string }

/**
 * `fake`, or `pi` with a credential, is healthy. `pi` with no credential at all is healthy too, as `needs-setup`, so a proxy
 * that routes only to healthy containers still serves `/settings` where the first credential is entered. `pi` with a
 * credential but an unusable setting (an invalid model, an unusable `BANGENT_PI_AGENT_DIR`) is unhealthy with the server's
 * reason. A failed run of a configured Pi stays healthy and is named: only a later run can clear the error.
 */
export function healthOf(config: ServerConfig): Health {
  if (config.provider === 'fake') return { healthy: true, line: 'healthy: provider fake' }
  const source = config.credentialSource === 'settings' ? 'settings' : config.credential
  if (source === undefined && config.configured === false) return { healthy: true, line: `needs-setup: provider pi has no credential: ${config.error ?? 'no credential source'}` }
  if (source === undefined) return { healthy: false, line: `unhealthy: provider pi is unavailable: ${config.error ?? 'no credential source'}` }
  const active = `healthy: provider pi, credential from ${source}`
  return { healthy: true, line: config.error === undefined ? active : `${active}; last error: ${config.error}` }
}
