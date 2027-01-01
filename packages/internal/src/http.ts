import type { ApiErrorCode, JsonObject, JsonValue } from '@bangent/protocol'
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

function isJsonObject(value: JsonValue): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export const MAX_JSON_BODY_BYTES = 1024 * 1024

export class BodyTooLargeError extends Error {
  constructor(
    readonly bytes: number,
    readonly limit: number,
  ) {
    super(`Request body exceeded ${limit} bytes.`)
  }
}

/** Reads a request body while enforcing `maxBytes` incrementally so chunked bodies without `Content-Length` fail fast. */
export async function readBodyWithLimit(request: Pick<Request, 'headers' | 'body'>, maxBytes: number): Promise<Uint8Array<ArrayBuffer>> {
  const rawLength = request.headers.get('content-length')
  if (rawLength !== null) {
    const declared = Number(rawLength)
    if (Number.isFinite(declared) && declared > maxBytes) {throw new BodyTooLargeError(declared, maxBytes)}
  }
  if (!request.body) {return new Uint8Array(0)}
  const reader = request.body.getReader()
  const chunks: Array<Uint8Array<ArrayBuffer>> = []
  let total = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) {break}
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new BodyTooLargeError(total, maxBytes)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  if (chunks.length === 0) {return new Uint8Array(0)}
  if (chunks.length === 1) {return chunks[0] ?? new Uint8Array(0)}
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return merged
}

export async function readJson(c: Context, shape: string, code: ApiErrorCode = 'invalid-body', maxBytes: number = MAX_JSON_BODY_BYTES): Promise<JsonObject> {
  let bytes: Uint8Array
  try {
    bytes = await readBodyWithLimit(c.req.raw, maxBytes)
  } catch (error) {
    if (error instanceof BodyTooLargeError) {throw new ApiError(413, code, `Body is too large (limit is ${maxBytes} bytes).`)}
    throw new ApiError(400, code, `Body must be JSON: ${shape}.`)
  }
  let body: JsonValue
  try {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Validated immediately by isJsonObject below.
    body = JSON.parse(new TextDecoder().decode(bytes)) as JsonValue
  } catch {
    throw new ApiError(400, code, `Body must be JSON: ${shape}.`)
  }
  if (!isJsonObject(body)) {
    throw new ApiError(400, code, `Body must be JSON: ${shape}.`)
  }
  return body
}

/** Credentials travel in the JSON body only; a query string on a credential route is refused before it is read. */
export function assertNoQuery(c: Context): void {
  if (new URL(c.req.url).search !== '') {throw new ApiError(400, 'credentials-in-url', 'Send credentials in the JSON body; this route takes no query string.')}
}

/** A strong entity tag for `body`, quoted as HTTP requires. */
export const entityTag = (body: string): string => `"${new Bun.CryptoHasher('sha256').update(body).digest('base64url').slice(0, 27)}"`

/** A weak tag compares equal to its strong form: a client that stored a compressed body revalidates with the `W/` its compressor added. */
const strongTag = (value: string) => (value.startsWith('W/') ? value.slice(2) : value)

/**
 * Whether an `If-None-Match` header names `tag`, or any representation with `*`.
 */
export function ifNoneMatch(header: string | null, tag: string): boolean {
  for (const part of header?.split(',') ?? []) {
    const value = part.trim()
    if (value === '*' || strongTag(value) === strongTag(tag)) {return true}
  }
  return false
}

/**
 * A JSON answer with a validator, so a client that already holds this body gets 304 and no body. `private` keeps a shared
 * cache out of one owner's data; `no-cache` still lets the browser store it and revalidate on every use.
 */
export function jsonCached(request: Request, value: unknown, cacheControl = 'private, no-cache'): Response {
  const body = JSON.stringify(value)
  const etag = entityTag(body)
  const headers = { 'cache-control': cacheControl, etag }
  if (ifNoneMatch(request.headers.get('if-none-match'), etag)) {return new Response(null, { status: 304, headers })}
  return new Response(body, { headers: { ...headers, 'content-type': 'application/json; charset=UTF-8' } })
}

export function finishRoutes<E extends Env>(app: Hono<E>) {
  app.notFound((c) => c.json({ error: { code: 'not-found', message: `No route for ${c.req.method} ${c.req.path}.` } }, 404))

  app.onError((error, c) => {
    if (error instanceof ApiError) {return c.json({ error: { code: error.code, message: error.message } }, error.status)}
    process.stderr.write(`${Bun.inspect(error)}\n`)
    return c.json({ error: { code: 'internal', message: 'Internal server error.' } }, 500)
  })
}

export function closeOnSignal(server: { stop(force?: boolean): Promise<void> }, service: { close(): Promise<void> }) {
  const stop = () => { void server.stop(true).then(() => service.close()).then(() => process.exit(0), () => process.exit(1)) }
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {process.once(signal, stop)}
}
