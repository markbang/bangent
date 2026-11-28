import type { Database } from 'bun:sqlite'
import type { UIMessageChunk } from 'ai'
import { openDatabase } from '../db/database'

export type StoredChunk = { seq: number; chunk: UIMessageChunk }

export type RunStoreOptions = {
  /** SQLite file, or `:memory:`. Defaults to `BANGENT_DB` or `<cwd>/.data/bangent.sqlite`. */
  path?: string
  /** Retention cap. When exceeded, the oldest finished runs are deleted; active runs are never evicted. */
  maxRuns?: number
}

type RunRow = { finished_at: number | null; last_seq: number }

const interruptedChunk: UIMessageChunk = { type: 'error', errorText: 'The run was interrupted by a server restart.' }

/**
 * Durable run log in SQLite. Chunks survive a restart and replay from any cursor.
 * Live readers are woken in-process; only this process appends to a run it created.
 */
export class RunStore {
  readonly #db: Database
  readonly #maxRuns: number
  readonly #wake = new Map<string, Set<() => void>>()
  #closed = false

  constructor({ path, maxRuns = 100 }: RunStoreOptions = {}) {
    if (!Number.isSafeInteger(maxRuns) || maxRuns < 1) throw new Error(`maxRuns must be a positive integer, got ${maxRuns}.`)
    this.#db = openDatabase(path)
    this.#maxRuns = maxRuns
    this.#recoverInterrupted()
    this.#evict()
  }

  /** `owner` is the account the run belongs to; a run without one is visible to no account. */
  create(id: string, owner?: string): void {
    if (this.#row(id)) throw new Error(`Run ${id} already exists`)
    this.#db.query('INSERT INTO runs (run_id, user_id, created_at) VALUES (?, ?, ?)').run(id, owner ?? null, Date.now())
    this.#evict()
  }

  has(id: string): boolean {
    return this.#row(id) !== undefined
  }

  /** Whether the run exists and belongs to `owner`. */
  ownedBy(id: string, owner: string): boolean {
    return this.#db.query('SELECT 1 FROM runs WHERE run_id = ? AND user_id = ?').get(id, owner) !== null
  }

  lastSeq(id: string): number {
    return this.#get(id).last_seq
  }

  isDone(id: string): boolean {
    return this.#get(id).finished_at !== null
  }

  append(id: string, chunk: UIMessageChunk): number {
    const seq = this.#db.transaction(() => {
      const updated = this.#db
        .query<{ last_seq: number }, [string]>(
          'UPDATE runs SET last_seq = last_seq + 1 WHERE run_id = ? AND finished_at IS NULL RETURNING last_seq',
        )
        .get(id)
      if (!updated) {
        this.#get(id)
        throw new Error(`Run ${id} is finished`)
      }
      this.#db.query('INSERT INTO events (run_id, seq, chunk) VALUES (?, ?, ?)').run(id, updated.last_seq, JSON.stringify(chunk))
      return updated.last_seq
    })()
    this.#notify(id)
    return seq
  }

  finish(id: string): void {
    this.#get(id)
    this.#db.query('UPDATE runs SET finished_at = ? WHERE run_id = ? AND finished_at IS NULL').run(Date.now(), id)
    this.#notify(id)
    this.#evict()
  }

  /** Yields every chunk with seq > afterSeq, then live chunks until the run finishes, is evicted, or the signal aborts. */
  async *read(id: string, afterSeq: number, signal?: AbortSignal): AsyncGenerator<StoredChunk> {
    this.#get(id)
    const after = this.#db.query<{ seq: number; chunk: string }, [string, number]>(
      'SELECT seq, chunk FROM events WHERE run_id = ? AND seq > ? ORDER BY seq',
    )
    let cursor = afterSeq
    while (!signal?.aborted && !this.#closed) {
      const rows = after.all(id, cursor)
      if (rows.length > 0) {
        for (const row of rows) {
          if (signal?.aborted) return
          cursor = row.seq
          yield { seq: row.seq, chunk: JSON.parse(row.chunk) as UIMessageChunk }
        }
        continue
      }
      const run = this.#row(id)
      if (!run || run.finished_at !== null) return
      await this.#waitFor(id, signal)
    }
  }

  close(): void {
    if (this.#closed) return
    this.#closed = true
    for (const id of [...this.#wake.keys()]) this.#notify(id)
    this.#db.close()
  }

  /** A run left unfinished by a previous process has no producer anymore: close it with an error chunk. */
  #recoverInterrupted(): void {
    const orphans = this.#db.query<{ run_id: string }, []>('SELECT run_id FROM runs WHERE finished_at IS NULL').all()
    for (const { run_id } of orphans) {
      this.append(run_id, interruptedChunk)
      this.finish(run_id)
    }
  }

  /** Retention: keep at most maxRuns; delete the oldest finished runs (created_at, then rowid) and, by cascade, their events. */
  #evict(): void {
    this.#db
      .query(
        `DELETE FROM runs WHERE rowid IN (
          SELECT rowid FROM runs WHERE finished_at IS NOT NULL
          ORDER BY created_at, rowid
          LIMIT max(0, (SELECT count(*) FROM runs) - ?)
        )`,
      )
      .run(this.#maxRuns)
  }

  #waitFor(id: string, signal?: AbortSignal): Promise<void> {
    return new Promise<void>((resolve) => {
      const waiters = this.#wake.get(id) ?? new Set()
      this.#wake.set(id, waiters)
      const wake = () => {
        waiters.delete(wake)
        if (waiters.size === 0) this.#wake.delete(id)
        signal?.removeEventListener('abort', wake)
        resolve()
      }
      waiters.add(wake)
      signal?.addEventListener('abort', wake, { once: true })
    })
  }

  #notify(id: string): void {
    for (const wake of [...(this.#wake.get(id) ?? [])]) wake()
  }

  #row(id: string): RunRow | undefined {
    return this.#db.query<RunRow, [string]>('SELECT finished_at, last_seq FROM runs WHERE run_id = ?').get(id) ?? undefined
  }

  #get(id: string): RunRow {
    const run = this.#row(id)
    if (!run) throw new Error(`Unknown run ${id}`)
    return run
  }
}
