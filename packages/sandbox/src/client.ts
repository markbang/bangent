import { execFrame, fsResult, record, sandboxError, toolResult } from './validation'
import { sandboxPaths } from './wire'
import type { FsRequest, JobRequest, FsResult, SandboxError, ToolName, ToolResult } from './wire'

export interface SandboxClientOptions {
  /** The sandbox service, e.g. `http://sandbox:49123`. */
  url: string
  token: string
  /** Defaults to the global `fetch`; tests pass the service's handler directly. */
  fetch?: (request: Request) => Promise<Response>
}

/** An error as the sandbox's filesystem or shell raised it, with its `code`, so Pi's tools word it as they would locally. */
export class SandboxOperationError extends Error {
  readonly code: string | undefined
  constructor({ message, code }: SandboxError) {
    super(message)
    this.code = code
  }
}

/** The sandbox could not be reached or refused the request; the operation did not run. */
export class SandboxUnavailableError extends Error {}

/** The server's side of the sandbox wire (ADR 0019). */
export class SandboxClient {
  readonly #url: string
  readonly #token: string
  readonly #fetch: (request: Request) => Promise<Response>

  constructor({ url, token, fetch: fetcher = (request) => fetch(request) }: SandboxClientOptions) {
    this.#url = url.replace(/\/+$/, '')
    this.#token = token
    this.#fetch = fetcher
  }

  async #post(path: string, body: unknown, signal?: AbortSignal): Promise<Response> {
    let response: Response
    try {
      response = await this.#fetch(
        new Request(`${this.#url}${path}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${this.#token}`, 'content-type': 'application/json' },
          body: JSON.stringify(body),
          ...(signal && { signal }),
        }),
      )
    } catch (error) {
      if (signal?.aborted) { throw new Error('aborted', { cause: error }) }
      throw new SandboxUnavailableError(`the sandbox at ${this.#url} is unreachable: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (response.status === 422) {
      const body: unknown = await response.json()
      if (!record(body) || !sandboxError(body.error)) { throw new SandboxUnavailableError('invalid sandbox error response') }
      throw new SandboxOperationError(body.error)
    }
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new SandboxUnavailableError(`the sandbox answered ${response.status}${text ? `: ${text}` : ''}`)
    }
    return response
  }

  async readFile(path: string): Promise<Buffer> {
    return Buffer.from(await (await this.#post(sandboxPaths.read, { path })).arrayBuffer())
  }

  async fs<Op extends FsRequest['op']>(request: Extract<FsRequest, { op: Op }>): Promise<FsResult[Op]> {
    const body: unknown = await (await this.#post(sandboxPaths.fs, request)).json()
    if (!record(body) || !fsResult<Op>(request.op, body.value)) { throw new SandboxUnavailableError(`invalid sandbox ${request.op} response`) }
    return body.value
  }

  async tool(name: ToolName, cwd: string, params: unknown, signal?: AbortSignal): Promise<ToolResult> {
    const body: unknown = await (await this.#post(sandboxPaths.tool, { name, cwd, params }, signal)).json()
    if (!record(body) || !toolResult(body.value)) { throw new SandboxUnavailableError(`invalid sandbox ${name} response`) }
    return body.value
  }

  /** Stops job `id`; false when it has already ended or is unknown. */
  async kill(id: string): Promise<boolean> {
    const body: unknown = await (await this.#post(sandboxPaths.kill, { id })).json()
    if (!record(body) || typeof body.value !== 'boolean') { throw new SandboxUnavailableError('invalid sandbox kill response') }
    return body.value
  }

  /**
   * Starts job `request.id` (or follows it, with `attach`) and streams its output to `onData`. Resolves with the exit code;
   * rejects with `aborted` or `timeout:<seconds>`, as Pi's local shell does, so its bash tool reports them the same way. `signal`
   * kills the job. A request that fails, or a server that goes away, leaves the job running (ADR 0020).
   */
  async exec(request: JobRequest, { onData, signal }: { onData: (data: Buffer) => void; signal?: AbortSignal }): Promise<{ exitCode: number | null }> {
    if (signal?.aborted) {throw new Error('aborted')}
    const reading = new AbortController()
    const onAbort = () => {
      reading.abort()
      void this.kill(request.id).catch(() => {})
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      const response = await this.#post(sandboxPaths.exec, request, reading.signal)
      if (!response.body) { throw new SandboxUnavailableError('the sandbox returned no command stream') }
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
      let buffer = ''
      try {
        for (;;) {
          const { value, done } = await reader.read()
          if (done) {break}
          buffer += value
          let newline: number
          while ((newline = buffer.indexOf('\n')) >= 0) {
            const frame: unknown = JSON.parse(buffer.slice(0, newline))
            if (!execFrame(frame)) { throw new SandboxUnavailableError('invalid sandbox command frame') }
            buffer = buffer.slice(newline + 1)
            if ('out' in frame) {onData(Buffer.from(frame.out, 'base64'))}
            else if ('exit' in frame) {return { exitCode: frame.exit }}
            else {throw new SandboxOperationError(frame.error)}
          }
        }
      } finally {
        reader.releaseLock()
      }
      throw new SandboxUnavailableError('the sandbox closed the command stream before it ended')
    } catch (error) {
      if (signal?.aborted) { throw new Error('aborted', { cause: error }) }
      throw error
    } finally {
      signal?.removeEventListener('abort', onAbort)
    }
  }
}
