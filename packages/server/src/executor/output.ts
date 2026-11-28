import type { OutputInfo, ProtocolInfo, Stream } from './types'

/** Captures one stream up to `limit` bytes, forwarding chunks and lines as they arrive; later bytes are counted and dropped. */
export class OutputCapture {
  private readonly chunks: Uint8Array[] = []
  private kept = 0
  private total = 0
  private truncated = false
  private readonly decoder = new TextDecoder()
  private partial = ''

  constructor(
    private readonly stream: Stream,
    private readonly limit: number,
    private readonly onChunk?: (stream: Stream, data: Uint8Array) => void,
    private readonly onLine?: (stream: Stream, line: string) => void,
  ) {}

  push(data: Uint8Array): void {
    this.total += data.byteLength
    const room = this.limit - this.kept
    if (room <= 0) {
      if (data.byteLength > 0) this.truncated = true
      return
    }
    const slice = data.byteLength > room ? data.subarray(0, room) : data
    if (slice !== data) this.truncated = true
    const copy = new Uint8Array(slice)
    this.chunks.push(copy)
    this.kept += copy.byteLength
    this.onChunk?.(this.stream, copy)
    if (this.onLine) this.lines(this.decoder.decode(copy, { stream: true }))
  }

  end(): void {
    if (!this.onLine) return
    this.lines(this.decoder.decode())
    if (this.partial) this.onLine(this.stream, this.partial)
    this.partial = ''
  }

  info(): OutputInfo {
    return { bytes: this.total, truncated: this.truncated, text: new TextDecoder().decode(Buffer.concat(this.chunks)) }
  }

  private lines(text: string): void {
    const parts = (this.partial + text).split('\n')
    this.partial = parts.pop()!
    for (const line of parts) this.onLine!(this.stream, line)
  }
}

const newline = 0x0a

/** Splits one stream into newline-framed messages up to a total byte limit; an unfinished message is never delivered. */
export class ProtocolReader {
  private pending: Uint8Array[] = []
  private pendingBytes = 0
  private accepted = 0
  private total = 0
  private messages = 0
  private error: string | null = null

  constructor(
    private readonly stream: Stream,
    private readonly limit: number,
    private readonly onMessage: (message: Uint8Array) => void,
    private readonly onError?: (error: string) => void,
  ) {}

  /** Returns the number of messages this chunk completed. */
  push(data: Uint8Array): number {
    this.total += data.byteLength
    if (this.error) return 0
    const room = this.limit - this.accepted
    const slice = data.byteLength > room ? data.subarray(0, room) : data
    this.accepted += slice.byteLength
    let delivered = 0
    let start = 0
    for (let nl = slice.indexOf(newline); nl !== -1; nl = slice.indexOf(newline, start)) {
      const part = slice.subarray(start, nl)
      const message = this.pending.length === 0 ? new Uint8Array(part) : new Uint8Array(Buffer.concat([...this.pending, part]))
      this.pending = []
      this.pendingBytes = 0
      start = nl + 1
      this.messages++
      delivered++
      this.onMessage(message)
    }
    if (start < slice.byteLength) {
      this.pending.push(new Uint8Array(slice.subarray(start)))
      this.pendingBytes += slice.byteLength - start
    }
    if (slice !== data) {
      this.fail(`the ${this.stream} protocol stream exceeded its ${this.limit}-byte limit after ${this.messages} messages; the unfinished message (${this.pendingBytes} bytes so far) and everything after it were dropped`)
    }
    return delivered
  }

  end(): void {
    if (!this.error && this.pendingBytes > 0) {
      this.fail(`the ${this.stream} protocol stream ended inside a message; its ${this.pendingBytes} bytes without a trailing newline were dropped`)
    }
  }

  info(): ProtocolInfo {
    return { stream: this.stream, bytes: this.total, messages: this.messages, truncated: this.error !== null, error: this.error }
  }

  private fail(error: string): void {
    this.error = error
    this.pending = []
    this.pendingBytes = 0
    this.onError?.(error)
  }
}
