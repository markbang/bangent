import { createHash, timingSafeEqual } from 'node:crypto'
import { createFindToolDefinition, createGrepToolDefinition } from '@earendil-works/pi-coding-agent'
import { errorOf, Jobs } from './jobs'
import { localFs, readLocal } from './local-fs'
import { type ExecFrame, type FsRequest, type JobRequest, type ReadRequest, sandboxPaths, type ToolRequest } from './wire'

export interface SandboxServiceOptions {
  /** The shared secret the server sends as `Authorization: Bearer <token>`. */
  token: string
  /** The environment a command starts from; `ExecRequest.env` adds to it. Default: this process's. */
  env?: Record<string, string | undefined>
  /** How long a finished command's output waits for a server that comes back for it. Default 1 hour. */
  keepMs?: number
}

const digest = (value: string) => createHash('sha256').update(value).digest()

const json = (body: unknown, status = 200) => Response.json(body, { status })
const failed = (error: unknown) => json({ error: errorOf(error) }, 422)

function exec(jobs: Jobs, request: JobRequest, signal: AbortSignal): Response {
  const encoder = new TextEncoder()
  if (!request.attach) jobs.start(request.id, request)
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      let open = true
      let stop = () => {}
      const end = () => {
        if (!open) return
        open = false
        stop()
        try {
          controller.close()
        } catch {}
      }
      const send = (frame: ExecFrame) => {
        if (!open) return
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(frame)}\n`))
        } catch {
          end()
          return
        }
        if (!('out' in frame)) end()
      }
      signal.addEventListener('abort', end, { once: true })
      stop = jobs.follow(request.id, request.from ?? 0, send)
      if (!open) stop()
    },
  })
  return new Response(body, { headers: { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' } })
}

async function tool(request: ToolRequest, signal: AbortSignal): Promise<unknown> {
  const definition = request.name === 'grep' ? createGrepToolDefinition(request.cwd) : createFindToolDefinition(request.cwd)
  const execute = definition.execute as (id: string, params: unknown, signal: AbortSignal) => Promise<unknown>
  return execute('sandbox', request.params, signal)
}

/**
 * The sandbox's execution service: Pi's tools act here, never in the server (ADR 0019). It runs commands with Pi's own local
 * shell backend (process group, timeout, abort), touches files with plain `fs`, and runs Pi's grep and find. A command is a job that
 * outlives its request, so a server that restarts reads it to its end (ADR 0020).
 */
export function createSandboxService({ token, env = process.env, keepMs }: SandboxServiceOptions): { fetch(request: Request): Promise<Response>; close(): void } {
  if (token.length < 16) throw new Error('BANGENT_SANDBOX_TOKEN must be at least 16 characters')
  const jobs = new Jobs({ env, ...(keepMs !== undefined && { keepMs }) })
  const sweeper = setInterval(() => jobs.sweep(), 60_000)
  sweeper.unref()
  const expected = digest(`Bearer ${token}`)
  const authorized = (request: Request) => timingSafeEqual(digest(request.headers.get('authorization') ?? ''), expected)

  return {
    close: () => clearInterval(sweeper),
    async fetch(request) {
      const { pathname } = new URL(request.url)
      if (pathname === sandboxPaths.health) return json({ ok: true })
      if (request.method !== 'POST') return json({ error: { message: 'not found' } }, 404)
      if (!authorized(request)) return json({ error: { message: 'unauthorized' } }, 401)
      let body: any
      try {
        body = await request.json()
      } catch {
        return json({ error: { message: 'the body is not JSON' } }, 400)
      }
      switch (pathname) {
        case sandboxPaths.exec:
          if (typeof body?.id !== 'string' || body.id === '' || body.id.length > 256) return json({ error: { message: 'exec needs an id' } }, 400)
          if (!body.attach && (typeof body?.command !== 'string' || typeof body?.cwd !== 'string')) return json({ error: { message: 'exec needs command and cwd' } }, 400)
          return exec(jobs, body as JobRequest, request.signal)
        case sandboxPaths.kill:
          if (typeof body?.id !== 'string') return json({ error: { message: 'kill needs an id' } }, 400)
          return json({ value: jobs.kill(body.id) })
        case sandboxPaths.read:
          try {
            return new Response(new Uint8Array(await readLocal((body as ReadRequest).path)), { headers: { 'content-type': 'application/octet-stream' } })
          } catch (error) {
            return failed(error)
          }
        case sandboxPaths.fs:
          try {
            return json({ value: await localFs(body as FsRequest) })
          } catch (error) {
            return failed(error)
          }
        case sandboxPaths.tool:
          if (body?.name !== 'grep' && body?.name !== 'find') return json({ error: { message: `unknown tool ${String(body?.name)}` } }, 400)
          try {
            return json({ value: await tool(body as ToolRequest, request.signal) })
          } catch (error) {
            return failed(error)
          }
        default:
          return json({ error: { message: 'not found' } }, 404)
      }
    },
  }
}
