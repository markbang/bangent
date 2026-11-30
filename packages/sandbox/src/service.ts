import { createHash, timingSafeEqual } from 'node:crypto'
import { createFindToolDefinition, createGrepToolDefinition, createLocalBashOperations } from '@earendil-works/pi-coding-agent'
import { localFs, readLocal } from './local-fs'
import { type ExecFrame, type ExecRequest, type FsRequest, type ReadRequest, type SandboxError, sandboxPaths, type ToolRequest } from './wire'

export interface SandboxServiceOptions {
  /** The shared secret the server sends as `Authorization: Bearer <token>`. */
  token: string
  /** The environment a command starts from; `ExecRequest.env` adds to it. Default: this process's. */
  env?: Record<string, string | undefined>
}

const digest = (value: string) => createHash('sha256').update(value).digest()

function errorOf(error: unknown): SandboxError {
  if (error instanceof Error) {
    const code = (error as NodeJS.ErrnoException).code
    return { message: error.message, ...(typeof code === 'string' && { code }) }
  }
  return { message: String(error) }
}

const json = (body: unknown, status = 200) => Response.json(body, { status })
const failed = (error: unknown) => json({ error: errorOf(error) }, 422)

function exec(request: ExecRequest, signal: AbortSignal, baseEnv: Record<string, string | undefined>): Response {
  const encoder = new TextEncoder()
  const shell = createLocalBashOperations()
  const env = Object.fromEntries(Object.entries({ ...baseEnv, ...request.env }).filter((entry): entry is [string, string] => entry[1] !== undefined))
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      let open = true
      const send = (frame: ExecFrame) => {
        if (!open) return
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(frame)}\n`))
        } catch {
          open = false
        }
      }
      shell
        .exec(request.command, request.cwd, {
          onData: (data) => send({ out: Buffer.from(data).toString('base64') }),
          signal,
          ...(request.timeout !== undefined && { timeout: request.timeout }),
          env,
        })
        .then(
          ({ exitCode }) => send({ exit: exitCode }),
          (error: unknown) => send({ error: errorOf(error) }),
        )
        .finally(() => {
          if (!open) return
          open = false
          try {
            controller.close()
          } catch {}
        })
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
 * shell backend (process group, timeout, abort), touches files with plain `fs`, and runs Pi's grep and find. It holds no state.
 */
export function createSandboxService({ token, env = process.env }: SandboxServiceOptions): { fetch(request: Request): Promise<Response> } {
  if (token.length < 16) throw new Error('BANGENT_SANDBOX_TOKEN must be at least 16 characters')
  const expected = digest(`Bearer ${token}`)
  const authorized = (request: Request) => timingSafeEqual(digest(request.headers.get('authorization') ?? ''), expected)

  return {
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
          if (typeof body?.command !== 'string' || typeof body?.cwd !== 'string') return json({ error: { message: 'exec needs command and cwd' } }, 400)
          return exec(body as ExecRequest, request.signal, env)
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
