import type { ServerConfig } from '../apps/web/server/local/provider'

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

/** `GET <base>/api/config` and its verdict; any failure to get a config is unhealthy. */
export async function probe(base: string, fetcher: (request: Request) => Response | Promise<Response> = fetch): Promise<Health> {
  const url = new URL('/api/config', base).href
  let response: Response
  try {
    response = await fetcher(new Request(url, { signal: AbortSignal.timeout(4000) }))
  } catch (error) {
    return { healthy: false, line: `unhealthy: GET ${url} failed: ${error instanceof Error ? error.message : String(error)}` }
  }
  if (response.status !== 200) return { healthy: false, line: `unhealthy: GET ${url} answered ${response.status}` }
  return healthOf((await response.json()) as ServerConfig)
}

if (import.meta.main) {
  const base = process.argv[2] ?? `http://127.0.0.1:${process.env.PORT ?? 3000}`
  const health = await probe(base)
  console.log(health.line)
  process.exit(health.healthy ? 0 : 1)
}
