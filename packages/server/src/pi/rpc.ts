import type { ModelRef } from '@bangent/protocol'
import type { PiAgentMessage, PiEvent } from '../chat/types'

/** `get_state` data as Pi 1.6.1 sends it (`docs/spikes/pi-rpc.md` §1). */
export type PiState = {
  sessionId: string
  sessionFile?: string
  model?: ModelRef
  isStreaming: boolean
  messageCount: number
  pendingMessageCount: number
  [key: string]: unknown
}

export type PiResponse = { id: string; type: 'response'; command: string; success: boolean; data?: unknown; error?: string }

export type PiCommand = { type: string; [key: string]: unknown }

export class PiRpcError extends Error {
  constructor(
    readonly code: 'rejected' | 'closed' | 'protocol' | 'timeout' | 'busy',
    message: string,
  ) {
    super(message)
    this.name = 'PiRpcError'
  }
}

type Pending = { command: string; resolve: (response: PiResponse) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }

const decoder = new TextDecoder()

/**
 * Pi's RPC protocol over a run's stdin and its newline-framed protocol stream: one JSON record per message.
 * Records of type `response` settle the request with their id; every other record is an event, queued in order for the current prompt.
 */
export class PiRpc {
  readonly #write: (line: string) => void
  readonly #pending = new Map<string, Pending>()
  readonly #events: PiEvent[] = []
  #wake: (() => void) | null = null
  #closed: PiRpcError | null = null
  #prompting = false
  #nextId = 0
  readonly #onEvent: (event: PiEvent) => PiEvent

  /** `write` sends one framed line to Pi's stdin; `onEvent` sees every event first and returns the one to queue. */
  constructor(write: (line: string) => void, { onEvent = (event) => event }: { onEvent?: (event: PiEvent) => PiEvent } = {}) {
    this.#write = write
    this.#onEvent = onEvent
  }

  /** For `ProtocolSpec.onMessage`. */
  receive(message: Uint8Array): void {
    if (this.#closed) return
    let record: { type?: unknown; id?: unknown }
    try {
      record = JSON.parse(decoder.decode(message))
    } catch {
      this.close(new PiRpcError('protocol', `Pi wrote a protocol record that is not JSON (${message.byteLength} bytes)`))
      return
    }
    if (record.type === 'response' && typeof record.id === 'string') {
      const pending = this.#pending.get(record.id)
      if (!pending) return
      this.#pending.delete(record.id)
      clearTimeout(pending.timer)
      const response = record as PiResponse
      if (response.success) pending.resolve(response)
      else pending.reject(new PiRpcError('rejected', `Pi refused ${pending.command}: ${response.error ?? JSON.stringify(response)}`))
      return
    }
    let event = record as PiEvent
    try {
      event = this.#onEvent(event)
    } catch (error) {
      this.close(new PiRpcError('protocol', `handling Pi's ${String(record.type)} event failed: ${error instanceof Error ? error.message : String(error)}`))
      return
    }
    this.#events.push(event)
    this.#notify()
  }

  /** Ends the channel: pending requests and the current prompt fail with `error`. Idempotent. */
  close(error: PiRpcError): void {
    if (this.#closed) return
    this.#closed = error
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.#pending.clear()
    this.#notify()
  }

  get closed(): PiRpcError | null {
    return this.#closed
  }

  /** Sends one command and resolves with its successful response; a refusal, a closed channel or no answer within `timeoutMs` rejects. */
  request(command: PiCommand, { timeoutMs = 30_000 }: { timeoutMs?: number } = {}): Promise<PiResponse> {
    if (this.#closed) return Promise.reject(this.#closed)
    const id = `req-${++this.#nextId}`
    return new Promise<PiResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id)
        reject(new PiRpcError('timeout', `Pi did not answer ${command.type} within ${timeoutMs} ms`))
      }, timeoutMs)
      this.#pending.set(id, { command: command.type, resolve, reject, timer })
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
    try {
      this.#write(`${JSON.stringify(record)}\n`)
    } catch (error) {
      throw new PiRpcError('closed', `could not write ${record.type} to Pi: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  async state(): Promise<PiState> {
    return (await this.request({ type: 'get_state' })).data as PiState
  }

  async messages(): Promise<PiAgentMessage[]> {
    return ((await this.request({ type: 'get_messages' })).data as { messages: PiAgentMessage[] }).messages
  }

  /** Resolves when Pi has acknowledged the abort, which it does after the prompt's `agent_settled`. */
  async abort(): Promise<void> {
    await this.request({ type: 'abort' })
  }

  /**
   * Sends one prompt and yields its events, `agent_settled` included, then stops. A settled prompt is only ever ended by
   * `agent_settled`: an abort arrives there too, with `aborted: true`. One prompt at a time.
   */
  async *prompt(message: string, model?: ModelRef): AsyncGenerator<PiEvent> {
    if (this.#prompting) throw new PiRpcError('busy', 'a prompt is already streaming; wait for its agent_settled or abort it')
    this.#prompting = true
    try {
      this.#events.length = 0
      if (model) {
        const current = (await this.state()).model
        if (model.provider !== current?.provider || model.id !== current.id) {
          await this.request({ type: 'set_model', provider: model.provider, modelId: model.id })
        }
      }
      await this.request({ type: 'prompt', message })
      for (;;) {
        const event = this.#events.shift()
        if (event) {
          yield event
          if (event.type === 'agent_settled') return
          continue
        }
        if (this.#closed) throw this.#closed
        await new Promise<void>((resolve) => (this.#wake = resolve))
      }
    } finally {
      this.#prompting = false
    }
  }

  #notify(): void {
    const wake = this.#wake
    this.#wake = null
    wake?.()
  }
}
