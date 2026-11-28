import type { Database } from 'bun:sqlite'
import { openDatabase } from '../db/database'
import { type PiHost, type PiHostStart, startPiHost } from './host'
import type { PiState } from './rpc'

/** Which Pi session belongs to a chat session, in the server's database; a row goes when its chat session is deleted. */
export class PiSessionStore {
  readonly #db: Database
  #closed = false

  /** `path`: the server's SQLite file, or `:memory:`. Defaults to `BANGENT_DB` or `<cwd>/.data/bangent.sqlite`. */
  constructor({ path }: { path?: string } = {}) {
    this.#db = openDatabase(path)
  }

  get(sessionId: string): string | undefined {
    return this.#db.query<{ pi_session_id: string }, [string]>('SELECT pi_session_id FROM pi_sessions WHERE session_id = ?').get(sessionId)?.pi_session_id
  }

  /** The chat session must exist; a different id for the same chat session replaces the old one. */
  set(sessionId: string, piSessionId: string): void {
    const now = Date.now()
    this.#db
      .query(
        'INSERT INTO pi_sessions (session_id, pi_session_id, created_at, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (session_id) DO UPDATE SET pi_session_id = excluded.pi_session_id, updated_at = excluded.updated_at',
      )
      .run(sessionId, piSessionId, now, now)
  }

  close(): void {
    if (this.#closed) return
    this.#closed = true
    this.#db.close()
  }
}

export type PiSession = { host: PiHost; state: PiState; resumed: boolean }

/**
 * Starts the chat session's Pi host on its stored Pi session, or on a new one whose id is then stored. Pi resumes a session
 * through its last completed message (`docs/spikes/pi-rpc.md` §3b); `get_messages` returns them.
 */
export async function startPiSession(store: PiSessionStore, chatSessionId: string, start: Omit<PiHostStart, 'sessionId'>): Promise<PiSession> {
  const stored = store.get(chatSessionId)
  const host = await startPiHost({ ...start, ...(stored !== undefined && { sessionId: stored }) })
  try {
    const state = await host.rpc.state()
    if (typeof state.sessionId !== 'string' || state.sessionId === '') throw new Error(`Pi's get_state returned no sessionId: ${JSON.stringify(state)}`)
    if (stored !== undefined && state.sessionId !== stored) {
      throw new Error(`Pi opened session ${state.sessionId} for chat session ${chatSessionId}, which is stored as ${stored}`)
    }
    if (stored === undefined) store.set(chatSessionId, state.sessionId)
    return { host, state, resumed: stored !== undefined }
  } catch (error) {
    await host.cancel()
    throw error
  }
}
