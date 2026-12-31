export function ntfyConfig(env: Record<string, string | undefined> | { BANGENT_NTFY_URL?: string; BANGENT_NTFY_TOKEN?: string }) {
  const endpoint = env.BANGENT_NTFY_URL?.trim()
  const token = env.BANGENT_NTFY_TOKEN?.trim()
  if (!endpoint && !token) {return undefined}
  const url = endpoint && URL.parse(endpoint)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || !/^\/[\w-]+$/.test(url.pathname)) {
    throw new Error('Set BANGENT_NTFY_URL to https://host/topic without credentials or query parameters.')
  }
  return { url, token }
}

export type Config = NonNullable<ReturnType<typeof ntfyConfig>>
export type Send = (url: URL, init: RequestInit) => Promise<Response>

export async function publishNotice(config: Config, outcome: string, send: Send = fetch) {
  const response = await send(config.url, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
    headers: { Title: 'Bangent', ...(config.token && { Authorization: `Bearer ${config.token}` }) },
    body: outcome === 'error' ? '任务失败 · Run failed' : '有新回复 · New reply',
  })
  await response.body?.cancel()
  return response.status
}

export function delivered(status: number) {
  return status !== 408 && status !== 429 && status < 500
}
