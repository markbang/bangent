import type { SessionStore } from './session-store'

export function ntfyConfig(env: Record<string, string | undefined>) {
  const endpoint = env.BANGENT_NTFY_URL?.trim()
  const token = env.BANGENT_NTFY_TOKEN?.trim()
  if (!endpoint && !token) {return undefined}
  const url = endpoint && URL.parse(endpoint)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || !/^\/[\w-]+$/.test(url.pathname)) {
    throw new Error('Set BANGENT_NTFY_URL to https://host/topic without credentials or query parameters.')
  }
  return { url, token }
}

type Config = NonNullable<ReturnType<typeof ntfyConfig>>

type Send = (url: URL, init: RequestInit) => Promise<Response>

export async function sendNextNotification(store: SessionStore, config: Config, now: number, send: Send = fetch) {
  const result = store.claimNotification(now)
  if (!result) {return}
  let status: number
  try {
    const response = await send(config.url, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
      headers: { Title: 'Bangent', ...(config.token && { Authorization: `Bearer ${config.token}` }) },
      body: result.outcome === 'error' ? '任务失败 · Run failed' : '有新回复 · New reply',
    })
    status = response.status
    await response.body?.cancel()
  } catch {
    process.stderr.write('Bangent: ntfy delivery failed. Check the network and BANGENT_NTFY_URL.\n')
    return
  }
  if (status >= 400) {process.stderr.write(`Bangent: ntfy returned HTTP ${status}. Check the topic and publishing permissions.\n`)}
  if (status !== 408 && status !== 429 && status < 500) {store.finishNotification(result.id)}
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
