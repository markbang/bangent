import { delivered, publishNotice } from '@bangent/internal/ntfy'
import type { Config, Send } from '@bangent/internal/ntfy'
import type { SessionStore } from './session-store'

export { ntfyConfig } from '@bangent/internal/ntfy'

export async function sendNextNotification(store: SessionStore, config: Config, now: number, send: Send = fetch) {
  const result = store.claimNotification(now)
  if (!result) {return}
  let status: number
  try {
    status = await publishNotice(config, result.outcome, send)
  } catch {
    process.stderr.write('Bangent: ntfy delivery failed. Check the network and BANGENT_NTFY_URL.\n')
    return
  }
  if (status >= 400) {process.stderr.write(`Bangent: ntfy returned HTTP ${status}. Check the topic and publishing permissions.\n`)}
  if (delivered(status)) {store.finishNotification(result.id)}
}

export function startNotifications(store: SessionStore, config: Config) {
  let active: Promise<void> | undefined
  const timer = setInterval(() => {
    active ??= sendNextNotification(store, config, Date.now())
      .catch(() => {process.stderr.write('Bangent: could not process queued notifications. Check the agent database.\n')})
      .finally(() => {active = undefined})
  }, 5000)
  timer.unref()
  return async () => {
    clearInterval(timer)
    await active
  }
}
