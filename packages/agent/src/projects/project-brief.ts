import type { Database } from 'bun:sqlite'

type Brief = { revision: string; updated_at: number; body: string }

export class ProjectBrief {
  constructor(private readonly db: Database, readonly owner: string, readonly cwd: string) {}

  privateChatCreatedAt(sessionId: string) {
    return this.db.query<{ created_at: number }, [string, string, string]>(`SELECT created_at FROM sessions WHERE user_id = ? AND cwd = ? AND session_id = ?
      AND shared = 0 AND archived = 0 AND deleted_at IS NULL`).get(this.owner, this.cwd, sessionId)?.created_at
  }

  privateChat(sessionId: string) {
    return this.privateChatCreatedAt(sessionId) !== undefined
  }

  defaults(sessionId: string) {
    if (!this.privateChat(sessionId)) {return []}
    return this.db.query<{ id: string; text: string }, [string, string]>(`
      SELECT id, body AS text FROM project_defaults WHERE user_id = ? AND cwd = ? ORDER BY rowid
    `).all(this.owner, this.cwd)
  }

  // Every edit gets a new id, so another chat's outstanding confirmation cannot overwrite it.
  changeDefault(sessionId: string, previous: string | undefined, text: string | undefined) {
    if (!this.privateChat(sessionId)) {return false}
    if (!text) {
      return !!previous && this.db.query('DELETE FROM project_defaults WHERE user_id = ? AND cwd = ? AND id = ?')
        .run(this.owner, this.cwd, previous).changes === 1
    }
    const id = crypto.randomUUID()
    if (previous) {
      return this.db.query('UPDATE OR IGNORE project_defaults SET id = ?, body = ? WHERE user_id = ? AND cwd = ? AND id = ?')
        .run(id, text, this.owner, this.cwd, previous).changes === 1
    }
    return this.db.query(`INSERT OR IGNORE INTO project_defaults (id, user_id, cwd, body)
      SELECT ?1, ?2, ?3, ?4 WHERE (SELECT COUNT(*) FROM project_defaults WHERE user_id = ?2 AND cwd = ?3) < 10`)
      .run(id, this.owner, this.cwd, text).changes === 1
  }

  recentChats(sessionId: string) {
    if (!this.privateChat(sessionId)) {return []}
    return this.db.query<{ id: string; file: string; createdAt: number }, [string, string, string]>(`
      SELECT session_id AS id, pi_session_file AS file, created_at AS createdAt FROM sessions
      WHERE user_id = ?1 AND cwd = ?2 AND session_id != ?3
        AND archived = 0 AND shared = 0 AND prompted = 1 AND deleted_at IS NULL
        AND pi_session_file IS NOT NULL AND run_started_at IS NULL
      ORDER BY updated_at DESC, created_at DESC, session_id DESC LIMIT 3
    `).all(this.owner, this.cwd, sessionId)
  }

  read() {
    return this.db.query<Brief, [string, string]>('SELECT revision, updated_at, body FROM project_briefs WHERE user_id = ? AND cwd = ?').get(this.owner, this.cwd)
  }

  save(revision: string | undefined, body: string): boolean {
    if (!body) {
      return revision === undefined ? !this.read() : this.db.query('DELETE FROM project_briefs WHERE user_id = ? AND cwd = ? AND revision = ?').run(this.owner, this.cwd, revision).changes === 1
    }
    const next = crypto.randomUUID()
    if (revision === undefined) {
      return this.db.query('INSERT INTO project_briefs (user_id, cwd, revision, updated_at, body) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING').run(this.owner, this.cwd, next, Date.now(), body).changes === 1
    }
    return this.db.query('UPDATE project_briefs SET revision = ?, updated_at = ?, body = ? WHERE user_id = ? AND cwd = ? AND revision = ?').run(next, Date.now(), body, this.owner, this.cwd, revision).changes === 1
  }
}
