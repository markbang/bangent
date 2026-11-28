import type { ServerConfig } from './local/provider'

export type Health = { healthy: boolean; line: string }

/**
 * Healthy unless Pi cannot start at all: Node or Pi missing, or its runtime did not open. A Pi with no model is healthy as
 * `needs-setup`, so a proxy that routes only to healthy containers still serves `/settings`, where a key is entered. A failed
 * run stays healthy and is named: only a later run, or a change to Pi's files, clears it.
 */
export function healthOf(config: ServerConfig): Health {
  if (config.provider === 'fake') return { healthy: true, line: 'healthy: provider fake' }
  if (config.status === 'unavailable') return { healthy: false, line: `unhealthy: provider pi is unavailable: ${config.error}` }
  if (config.status === 'needs-setup') return { healthy: true, line: `needs-setup: provider pi has no model: ${config.error}` }
  return { healthy: true, line: `healthy: provider pi, model ${config.model}${config.error === undefined ? '' : `; last error: ${config.error}`}` }
}
