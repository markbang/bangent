import type { ServerConfig } from '@bangent/protocol'

export type Health = { healthy: boolean; line: string }

/**
 * Healthy unless Pi cannot start at all: Node or Pi missing. A Pi with no model is healthy as `needs-setup`, so a proxy that
 * routes only to healthy containers still serves `/settings`, where a key is entered.
 */
export function healthOf(config: ServerConfig): Health {
  if (config.status === 'unavailable') {return { healthy: false, line: `unhealthy: Pi is unavailable: ${config.error}` }}
  if (config.status === 'needs-setup') {return { healthy: true, line: `needs-setup: Pi has no model: ${config.error}` }}
  return { healthy: true, line: `healthy: ${config.provider}, model ${config.model}${config.error === undefined ? '' : `; ${config.error}`}` }
}
