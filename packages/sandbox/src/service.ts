import { constantTimeEqual } from '@bangent/protocol'
import { createFindTool, createGrepTool } from '@earendil-works/pi-coding-agent'
import { errorOf, Jobs } from './jobs'
import { localFs, MAX_LOCAL_READ_BYTES, readLocal } from './local-fs'
import { fsRequest, record, stringMap } from './validation'
import { sandboxPaths } from './wire'
import type { ExecFrame, ToolRequest } from './wire'

export interface SandboxServiceOptions {
  /** The shared secret the agent sends as `Authorization: Bearer <token>`. */
  token: string
  /** The environment a command starts from; `ExecRequest.env` adds to it. Default: this process's. */
  env?: Record<string, string | undefined>
  /** How long a finished command's output waits for an agent that comes back for it. Default 1 hour. */
  keepMs?: number
  /** Maximum output bytes kept per job before older output is dropped. Default 16 MiB. */
  maxOutputBytes?: number
  /** Total output bytes kept across all jobs before least-recently-used finished jobs are evicted. Default 128 MiB. */
  maxTotalOutputBytes?: number
  /** How often expired finished jobs are swept in the background. Default 60 s. */
  sweepIntervalMs?: number
  /** Clock source for job expiry and eviction ordering. Default: `Date.now`. */
  now?: () => number
  /** Maximum bytes `readLocal` will return in one `/fs/read` response. Default 32 MiB. */
  maxReadBytes?: number
  /** Maximum bytes accepted for a JSON request body. Default 32 MiB. */
  maxBodyBytes?: number
}

const digest = (value: string) => new Bun.CryptoHasher('sha256').update(value).digest()

const json = (body: unknown, status = 200) => Response.json(body, { status })
const failed = (error: unknown) => json({ error: errorOf(error) }, 422)

const isNonNegativeInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

const isPositiveInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0

const isPositiveFinite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0

class RequestTooLargeError extends Error {}

async function readBodyText(request: Request, maxBytes: number): Promise<string> {
  const rawLength = request.headers.get('content-length')
  if (rawLength !== null) {
    const declared = Number(rawLength)
    if (Number.isFinite(declared) && declared > maxBytes) {throw new RequestTooLargeError()}
  }
  if (!request.body) {throw new SyntaxError('empty body')}
  const reader = request.body.getReader()
  const chunks: Array<Uint8Array> = []
  let total = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) {break}
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new RequestTooLargeError()
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const first = chunks[0]
  const merged = chunks.length === 1 && first ? first : Buffer.concat(chunks, total)
  return new TextDecoder().decode(merged)
}

function follow(jobs: Jobs, id: string, from: number, signal: AbortSignal): Response {
  const encoder = new TextEncoder()
  let end: (() => void) | undefined
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      let open = true
      let stop: (() => void) | undefined = undefined
      const finish = () => {
        if (!open) {return}
        open = false
        signal.removeEventListener('abort', finish)
        stop?.()
        try {
          controller.close()
        } catch {
          // A disconnected reader may already have closed the controller.
        }
      }
      end = finish
      const send = (frame: ExecFrame) => {
        if (!open) {return}
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(frame)}\n`))
        } catch {
          finish()
          return
        }
        if (!('out' in frame)) {finish()}
      }
      if (signal.aborted) {
        finish()
        return
      }
      signal.addEventListener('abort', finish, { once: true })
      stop = jobs.follow(id, from, send)
      if (!open) {stop()}
    },
    cancel() {
      end?.()
    },
  })
  return new Response(body, { headers: { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' } })
}

function tool({ name, cwd, params }: ToolRequest, signal: AbortSignal) {
  if (!record(params) || typeof params.pattern !== 'string' ||
      (params.path !== undefined && typeof params.path !== 'string') ||
      (params.limit !== undefined && !isPositiveInt(params.limit))) {
    throw new Error(`invalid ${name} parameters`)
  }
  const common = { pattern: params.pattern, ...(params.path !== undefined && { path: params.path }), ...(params.limit !== undefined && { limit: params.limit }) }
  if (name === 'find') { return createFindTool(cwd).execute('sandbox', common, signal) }
  if ((params.glob !== undefined && typeof params.glob !== 'string') ||
      (params.context !== undefined && !isNonNegativeInt(params.context)) ||
      (params.literal !== undefined && typeof params.literal !== 'boolean') ||
      (params.ignoreCase !== undefined && typeof params.ignoreCase !== 'boolean')) {
    throw new Error('invalid grep parameters')
  }
  return createGrepTool(cwd).execute('sandbox', {
    ...common,
    ...(params.glob !== undefined && { glob: params.glob }),
    ...(params.context !== undefined && { context: params.context }),
    ...(params.literal !== undefined && { literal: params.literal }),
    ...(params.ignoreCase !== undefined && { ignoreCase: params.ignoreCase }),
  }, signal)
}

/**
 * The sandbox's execution service: Pi's tools act here, never in the agent (ADR 0019). It runs commands with Pi's own local
 * shell backend (process group, timeout, abort), touches files with plain `fs`, and runs Pi's grep and find. A command is a job that
 * outlives its request, so an agent that restarts reads it to its end (ADR 0020).
 */
export function createSandboxService({
  token,
  env = process.env,
  keepMs,
  maxOutputBytes,
  maxTotalOutputBytes,
  sweepIntervalMs = 60_000,
  now,
  maxReadBytes = MAX_LOCAL_READ_BYTES,
  maxBodyBytes = MAX_LOCAL_READ_BYTES,
}: SandboxServiceOptions) {
  if (token.length < 16) {throw new Error('BANGENT_SANDBOX_TOKEN must be at least 16 characters')}
  const jobs = new Jobs({
    env,
    ...(keepMs !== undefined && { keepMs }),
    ...(maxOutputBytes !== undefined && { maxOutputBytes }),
    ...(maxTotalOutputBytes !== undefined && { maxTotalOutputBytes }),
    ...(now !== undefined && { now }),
  })
  const sweeper = setInterval(() => jobs.sweep(), sweepIntervalMs)
  sweeper.unref()
  const expected = digest(`Bearer ${token}`)
  const authorized = (request: Request) => constantTimeEqual(digest(request.headers.get('authorization') ?? ''), expected)

  return {
    async close() {
      clearInterval(sweeper)
      await jobs.close()
    },
    async fetch(request: Request) {
      const { pathname } = new URL(request.url)
      if (pathname === sandboxPaths.health) {return json({ ok: true })}
      if (request.method !== 'POST') {return json({ error: { message: 'not found' } }, 404)}
      if (!authorized(request)) {return json({ error: { message: 'unauthorized' } }, 401)}
      let input: unknown
      try {
        input = JSON.parse(await readBodyText(request, maxBodyBytes))
      } catch (error) {
        if (error instanceof RequestTooLargeError) {return json({ error: { message: 'request body is too large' } }, 413)}
        return json({ error: { message: 'the body is not JSON' } }, 400)
      }
      const body = record(input) ? input : {}
      switch (pathname) {
        case sandboxPaths.exec:
          if (typeof body?.id !== 'string' || body.id === '' || body.id.length > 256) {return json({ error: { message: 'exec needs an id' } }, 400)}
          if (body.from !== undefined && !isNonNegativeInt(body.from)) { return json({ error: { message: 'invalid exec offset' } }, 400) }
          if (!body.attach) {
            if (typeof body.command !== 'string' || typeof body.cwd !== 'string') { return json({ error: { message: 'exec needs command and cwd' } }, 400) }
            if ((body.timeout !== undefined && !isPositiveFinite(body.timeout)) || (body.env !== undefined && !stringMap(body.env))) {
              return json({ error: { message: 'invalid exec options' } }, 400)
            }
            jobs.start(body.id, { command: body.command, cwd: body.cwd, ...(body.timeout !== undefined && { timeout: body.timeout }), ...(body.env !== undefined && { env: body.env }) })
          }
          return follow(jobs, body.id, body.from ?? 0, request.signal)
        case sandboxPaths.kill:
          if (typeof body?.id !== 'string') {return json({ error: { message: 'kill needs an id' } }, 400)}
          return json({ value: jobs.kill(body.id) })
        case sandboxPaths.read:
          try {
            if (typeof body.path !== 'string') { throw new Error('read needs a path') }
            return new Response(await readLocal(body.path, maxReadBytes), { headers: { 'content-type': 'application/octet-stream' } })
          } catch (error) {
            return failed(error)
          }
        case sandboxPaths.fs:
          try {
            if (!fsRequest(body)) { throw new Error('invalid filesystem request') }
            return json({ value: await localFs(body) })
          } catch (error) {
            return failed(error)
          }
        case sandboxPaths.tool:
          if (body?.name !== 'grep' && body?.name !== 'find') {return json({ error: { message: `unknown tool ${String(body?.name)}` } }, 400)}
          try {
            if (typeof body.cwd !== 'string') { throw new Error('tool needs a cwd') }
            return json({ value: await tool({ name: body.name, cwd: body.cwd, params: body.params }, request.signal) })
          } catch (error) {
            return failed(error)
          }
        default:
          return json({ error: { message: 'not found' } }, 404)
      }
    },
  }
}
