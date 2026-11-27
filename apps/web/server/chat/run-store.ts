import type { UIMessageChunk } from 'ai'

export type StoredChunk = { seq: number; chunk: UIMessageChunk }

type Run = {
  id: string
  chunks: UIMessageChunk[]
  done: boolean
  wake: Set<() => void>
}

/**
 * Process-local run log. Chunks are kept for replay until the process exits;
 * durable storage replaces this when sessions must survive a host restart.
 */
export class RunStore {
  readonly #runs = new Map<string, Run>()

  create(id: string): void {
    if (this.#runs.has(id)) throw new Error(`Run ${id} already exists`)
    this.#runs.set(id, { id, chunks: [], done: false, wake: new Set() })
  }

  has(id: string): boolean {
    return this.#runs.has(id)
  }

  lastSeq(id: string): number {
    return this.#get(id).chunks.length
  }

  isDone(id: string): boolean {
    return this.#get(id).done
  }

  append(id: string, chunk: UIMessageChunk): number {
    const run = this.#get(id)
    if (run.done) throw new Error(`Run ${id} is finished`)
    run.chunks.push(chunk)
    this.#notify(run)
    return run.chunks.length
  }

  finish(id: string): void {
    const run = this.#get(id)
    run.done = true
    this.#notify(run)
  }

  /** Yields every chunk with seq > afterSeq, then live chunks until the run finishes or the signal aborts. */
  async *read(id: string, afterSeq: number, signal?: AbortSignal): AsyncGenerator<StoredChunk> {
    const run = this.#get(id)
    let next = afterSeq + 1
    while (!signal?.aborted) {
      if (next <= run.chunks.length) {
        yield { seq: next, chunk: run.chunks[next - 1]! }
        next++
        continue
      }
      if (run.done) return
      await new Promise<void>((resolve) => {
        const wake = () => {
          run.wake.delete(wake)
          signal?.removeEventListener('abort', wake)
          resolve()
        }
        run.wake.add(wake)
        signal?.addEventListener('abort', wake, { once: true })
      })
    }
  }

  #notify(run: Run): void {
    for (const wake of [...run.wake]) wake()
  }

  #get(id: string): Run {
    const run = this.#runs.get(id)
    if (!run) throw new Error(`Unknown run ${id}`)
    return run
  }
}
