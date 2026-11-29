export type PiRecord = { type: string; [key: string]: unknown }

export type PiCommand = { type: string; [key: string]: unknown }

export class PiRpcError extends Error {
  constructor(
    readonly code: 'rejected' | 'closed' | 'protocol' | 'timeout',
    message: string,
  ) {
    super(message)
    this.name = 'PiRpcError'
  }
}

type Pending = { command: string; resolve: (data: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> | undefined }

/**
 * Pi's RPC protocol (`pi docs/rpc.md`): one JSON record per line each way. A `response` settles the request with its id;
 * every other record goes to `onRecord`, in order.
 */
export class PiRpc {
  readonly #write: (line: string) => void
  readonly #onRecord: (record: PiRecord) => void
  readonly #pending = new Map<string, Pending>()
  #closed: PiRpcError | null = null
  #nextId = 0

  constructor(write: (line: string) => void, onRecord: (record: PiRecord) => void) {
    this.#write = write
    this.#onRecord = onRecord
  }

  /** One line of Pi's stdout, without its newline. */
  receive(line: string): void {
    if (this.#closed || line.trim() === '') return
    let record: PiRecord
    try {
      record = JSON.parse(line)
    } catch {
      this.close(new PiRpcError('protocol', `Pi wrote a line that is not JSON (${line.length} characters)`))
      return
    }
    if (record.type === 'response' && typeof record.id === 'string') {
      const pending = this.#pending.get(record.id)
      if (!pending) return
      this.#pending.delete(record.id)
      clearTimeout(pending.timer)
      if (record.success === true) pending.resolve(record.data)
      else pending.reject(new PiRpcError('rejected', typeof record.error === 'string' ? record.error : `Pi refused ${pending.command}`))
      return
    }
    this.#onRecord(record)
  }

  /** Ends the channel: pending requests fail with `error`. Idempotent. */
  close(error: PiRpcError): void {
    if (this.#closed) return
    this.#closed = error
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.#pending.clear()
  }

  get closed(): PiRpcError | null {
    return this.#closed
  }

  /** Sends one command and resolves with its response's `data`. `timeoutMs` 0 waits as long as Pi takes. */
  request<T = unknown>(command: PiCommand, { timeoutMs = 30_000 }: { timeoutMs?: number } = {}): Promise<T> {
    if (this.#closed) return Promise.reject(this.#closed)
    const id = `bangent-${++this.#nextId}`
    return new Promise<T>((resolve, reject) => {
      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              this.#pending.delete(id)
              reject(new PiRpcError('timeout', `Pi did not answer ${command.type} within ${timeoutMs} ms`))
            }, timeoutMs)
          : undefined
      this.#pending.set(id, { command: command.type, resolve: resolve as (data: unknown) => void, reject, timer })
      try {
        this.#write(`${JSON.stringify({ ...command, id })}\n`)
      } catch (error) {
        clearTimeout(timer)
        this.#pending.delete(id)
        reject(new PiRpcError('closed', `could not write ${command.type} to Pi: ${error instanceof Error ? error.message : String(error)}`))
      }
    })
  }

  /** Writes a record Pi answers with no response, such as `extension_ui_response`. */
  send(record: PiCommand): void {
    if (this.#closed) throw this.#closed
    this.#write(`${JSON.stringify(record)}\n`)
  }
}
