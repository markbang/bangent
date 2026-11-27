import type { OutputInfo, Stream } from './types'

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
