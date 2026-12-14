import type { Database } from 'bun:sqlite'

type Brief = { revision: string; updated_at: number; body: string }

export class ProjectBrief {
  constructor(private readonly db: Database, private readonly owner: string, private readonly cwd: string) {}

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
