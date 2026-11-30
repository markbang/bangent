type Health = { healthy: boolean; line: string }

/** `GET <base>/api/health`, public and minimal: `{ ok: true }` with 200 is healthy; anything else is not. */
export async function probe(base: string, fetcher: (request: Request) => Response | Promise<Response> = fetch): Promise<Health> {
  const url = new URL('/api/health', base).href
  let response: Response
  try {
    response = await fetcher(new Request(url, { signal: AbortSignal.timeout(4000) }))
  } catch (error) {
    return { healthy: false, line: `unhealthy: GET ${url} failed: ${error instanceof Error ? error.message : String(error)}` }
  }
  const body: unknown = await response.json().catch(() => undefined)
  if (response.status !== 200 || typeof body !== 'object' || body === null || !('ok' in body) || body.ok !== true) {return { healthy: false, line: `unhealthy: GET ${url} answered ${response.status}` }}
  return { healthy: true, line: 'healthy' }
}

if (import.meta.main) {
  const base = process.argv[2] ?? `http://127.0.0.1:${process.env.PORT ?? 3000}`
  const health = await probe(base)
  process.stdout.write(`${health.line}\n`)
  process.exit(health.healthy ? 0 : 1)
}
