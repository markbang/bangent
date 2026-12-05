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
export class SandboxUnavailableError extends Error {
  readonly status: number | undefined
  constructor(message: string, status?: number) {
    super(message)
    this.status = status
  }
}

const invalidPayload = Symbol('invalid-sandbox-payload')

function snippetOf(text: string): string {
  return text.trim().slice(0, 200)
}

async function parseSandboxJson<T>(response: Response, context: string, extract: (body: unknown) => T | typeof invalidPayload): Promise<T> {
  const text = await response.text()
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    const snippet = snippetOf(text)
    throw new SandboxUnavailableError(
      `the sandbox returned non-JSON for ${context} (${response.status})${snippet ? `: ${snippet}` : ''}`,
      response.status,
    )
  }
  const value = extract(parsed)
  if (value === invalidPayload) {
    throw new SandboxUnavailableError(`invalid sandbox ${context} response (${response.status})`, response.status)
  }
  return value
}

/** The agent's side of the sandbox wire (ADR 0019). */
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
      const error = await parseSandboxJson(response, 'error', (body) =>
        record(body) && sandboxError(body.error) ? body.error : invalidPayload)
      throw new SandboxOperationError(error)
    }
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      const snippet = snippetOf(text)
      throw new SandboxUnavailableError(
        `the sandbox answered ${response.status}${snippet ? `: ${snippet}` : ''}`,
        response.status,
      )
    }
    return response
  }

  async health({ signal }: { signal?: AbortSignal } = {}): Promise<boolean> {
    if (signal?.aborted) {throw new Error('aborted')}
    const response = await this.#fetch(
      new Request(`${this.#url}${sandboxPaths.health}`, {
        method: 'GET',
        headers: { accept: 'application/json' },
        ...(signal && { signal }),
      }),
    )
    if (!response.ok || signal?.aborted) {
      if (response.body && !response.body.locked) {void response.body.cancel().catch(() => {})}
      if (signal?.aborted) {throw new Error('aborted')}
      return false
    }
    if (!response.body) {return false}
    const reader = response.body.getReader()
    const onAbort = () => { void reader.cancel().catch(() => {}) }
    signal?.addEventListener('abort', onAbort, { once: true })
    const decoder = new TextDecoder()
    let text = ''
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (signal?.aborted) {throw new Error('aborted')}
        if (done) {break}
        text += decoder.decode(value, { stream: true })
      }
      text += decoder.decode()
    } finally {
      signal?.removeEventListener('abort', onAbort)
      try {
        reader.releaseLock()
      } catch {
        // Stream may already be cancelled or closed.
      }
    }
    try {
      const body: unknown = JSON.parse(text)
      return record(body) && body.ok === true
    } catch {
      return false
    }
  }

  async readFile(path: string): Promise<Buffer> {
    return Buffer.from(await (await this.#post(sandboxPaths.read, { path })).arrayBuffer())
  }

  async fs<Op extends FsRequest['op']>(request: Extract<FsRequest, { op: Op }>): Promise<FsResult[Op]> {
    return parseSandboxJson(await this.#post(sandboxPaths.fs, request), request.op, (body) =>
      record(body) && fsResult<Op>(request.op, body.value) ? body.value : invalidPayload)
  }

  async tool(name: ToolName, cwd: string, params: unknown, signal?: AbortSignal): Promise<ToolResult> {
    return parseSandboxJson(await this.#post(sandboxPaths.tool, { name, cwd, params }, signal), name, (body) =>
      record(body) && toolResult(body.value) ? body.value : invalidPayload)
  }

  /** Stops job `id`; false when it has already ended or is unknown. */
  async kill(id: string): Promise<boolean> {
    return parseSandboxJson(await this.#post(sandboxPaths.kill, { id }), 'kill', (body) =>
      record(body) && typeof body.value === 'boolean' ? body.value : invalidPayload)
  }

  /**
   * Starts job `request.id` (or follows it, with `attach`) and streams its output to `onData`. Resolves with the exit code;
   * rejects with `aborted` or `timeout:<seconds>`, as Pi's local shell does, so its bash tool reports them the same way. `signal`
   * kills the job. A request that fails, or an agent that goes away, leaves the job running (ADR 0020).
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
      if (!response.body) { throw new SandboxUnavailableError(`the sandbox returned no command stream (${response.status})`, response.status) }
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
      let buffer = ''
      try {
        for (;;) {
          const { value, done } = await reader.read()
          if (done) {break}
          buffer += value
          let newline: number
          while ((newline = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, newline)
            buffer = buffer.slice(newline + 1)
            let frame: unknown
            try {
              frame = JSON.parse(line)
            } catch {
              const snippet = snippetOf(line)
              throw new SandboxUnavailableError(
                `the sandbox returned non-JSON command frame (${response.status})${snippet ? `: ${snippet}` : ''}`,
                response.status,
              )
            }
            if (!execFrame(frame)) { throw new SandboxUnavailableError(`invalid sandbox command frame (${response.status})`, response.status) }
            if ('out' in frame) {onData(Buffer.from(frame.out, 'base64'))}
            else if ('exit' in frame) {return { exitCode: frame.exit }}
            else {throw new SandboxOperationError(frame.error)}
          }
        }
      } finally {
        reader.releaseLock()
      }
      throw new SandboxUnavailableError(`the sandbox closed the command stream before it ended (${response.status})`, response.status)
    } catch (error) {
      if (signal?.aborted) { throw new Error('aborted', { cause: error }) }
      throw error
    } finally {
      signal?.removeEventListener('abort', onAbort)
    }
  }
}
