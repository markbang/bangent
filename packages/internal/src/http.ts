import type { ApiErrorCode } from '@bangent/protocol'
import type { Context, Env, Hono } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'

export class ApiError extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    readonly code: ApiErrorCode,
    message: string,
  ) {
    super(message)
  }
}

export async function readJson(c: Context, shape: string, code: ApiErrorCode = 'invalid-body'): Promise<Record<string, unknown>> {
  let body: unknown
  try {
    body = await c.req.json()
  } catch {
    throw new ApiError(400, code, `Body must be JSON: ${shape}.`)
  }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new ApiError(400, code, `Body must be JSON: ${shape}.`)
  return body as Record<string, unknown>
}

/** Credentials travel in the JSON body only; a query string on a credential route is refused before it is read. */
export function assertNoQuery(c: Context): void {
  if (new URL(c.req.url).search !== '') throw new ApiError(400, 'credentials-in-url', 'Send credentials in the JSON body; this route takes no query string.')
}

export function finishRoutes<E extends Env>(app: Hono<E>) {
  app.notFound((c) => c.json({ error: { code: 'not-found', message: `No route for ${c.req.method} ${c.req.path}.` } }, 404))

  app.onError((error, c) => {
    if (error instanceof ApiError) return c.json({ error: { code: error.code, message: error.message } }, error.status)
    console.error(error)
    return c.json({ error: { code: 'internal', message: 'Internal server error.' } }, 500)
  })
}

export function closeOnSignal(server: { stop(force?: boolean): Promise<void> }, service: { close(): Promise<void> }) {
  const stop = () => { void server.stop(true).then(() => service.close()).then(() => process.exit(0), () => process.exit(1)) }
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, stop)
}
