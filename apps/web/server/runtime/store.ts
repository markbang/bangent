import { Database } from 'bun:sqlite'
import type { Exit } from '../executor'
import type { RuntimeRunInfo, RuntimeRunStatus } from './types'

const schema = `
CREATE TABLE runs (
  id TEXT PRIMARY KEY,
  workspace TEXT NOT NULL,
  project_root TEXT NOT NULL,
  holder TEXT NOT NULL,
  executor_run_id TEXT,
  status TEXT NOT NULL,
  pre_seq INTEGER,
  post_seq INTEGER,
  post_trusted INTEGER NOT NULL DEFAULT 0,
  post_error TEXT,
  start_error TEXT,
  recovery TEXT,
  exit TEXT,
  started_at INTEGER NOT NULL,
  ended_at INTEGER
);
CREATE INDEX runs_unfinished ON runs (status) WHERE status IN ('running', 'posting');
`

export type RunRow = {
  id: string
  workspace: string
  project_root: string
  holder: string
  executor_run_id: string | null
  status: RuntimeRunStatus
  pre_seq: number | null
  post_seq: number | null
  post_trusted: number
  post_error: string | null
  start_error: string | null
  recovery: string | null
  exit: string | null
  started_at: number
  ended_at: number | null
}

/** Durable link between a facade run, its executor run and its checkpoints. No argv, environment or output. */
export class RuntimeStore {
  private readonly db: Database

  constructor(path: string) {
    this.db = new Database(path, { create: true, strict: true })
    this.db.run('PRAGMA journal_mode = WAL')
    this.db.run('PRAGMA synchronous = FULL')
    this.db.run('PRAGMA busy_timeout = 5000')
    const version = this.db.query<{ user_version: number }, []>('PRAGMA user_version').get()?.user_version ?? 0
    if (version > 1) throw new Error(`Runtime database ${path} is at schema version ${version}, newer than this server supports (1). Upgrade the server.`)
    if (version === 0) {
      this.db.transaction(() => {
        this.db.run(schema)
        this.db.run('PRAGMA user_version = 1')
      })()
    }
  }

  close(): void {
    this.db.close()
  }

  insert(row: Pick<RunRow, 'id' | 'workspace' | 'project_root' | 'holder' | 'pre_seq' | 'started_at'>): void {
    this.db
      .query("INSERT INTO runs (id, workspace, project_root, holder, status, pre_seq, started_at) VALUES (?, ?, ?, ?, 'running', ?, ?)")
      .run(row.id, row.workspace, row.project_root, row.holder, row.pre_seq, row.started_at)
  }

  setExecutorRun(id: string, executorRunId: string): void {
    this.db.query('UPDATE runs SET executor_run_id = ? WHERE id = ?').run(executorRunId, id)
  }

  abort(id: string, endedAt: number, startError: string): void {
    this.db.query("UPDATE runs SET status = 'aborted', start_error = ?, ended_at = ? WHERE id = ?").run(startError, endedAt, id)
  }

  posting(id: string, exit: Exit): void {
    this.db.query("UPDATE runs SET status = 'posting', exit = ? WHERE id = ?").run(JSON.stringify(exit), id)
  }

  end(id: string, endedAt: number, post: { seq: number | null; trusted: boolean; error: string | null }): void {
    this.db
      .query("UPDATE runs SET status = 'ended', post_seq = ?, post_trusted = ?, post_error = ?, ended_at = ? WHERE id = ?")
      .run(post.seq, post.trusted ? 1 : 0, post.error, endedAt, id)
  }

  recover(id: string, fields: { status: 'ended' | 'interrupted'; exit: Exit | null; postError: string; recovery: NonNullable<RuntimeRunInfo['recovery']>; endedAt: number }): void {
    this.db
      .query('UPDATE runs SET status = ?, exit = ?, post_seq = NULL, post_trusted = 0, post_error = ?, recovery = ?, ended_at = ? WHERE id = ?')
      .run(fields.status, fields.exit ? JSON.stringify(fields.exit) : null, fields.postError, JSON.stringify(fields.recovery), fields.endedAt, id)
  }

  unfinished(): RunRow[] {
    return this.db.query<RunRow, []>("SELECT * FROM runs WHERE status IN ('running', 'posting') ORDER BY started_at").all()
  }

  get(id: string): RunRow | undefined {
    return this.db.query<RunRow, [string]>('SELECT * FROM runs WHERE id = ?').get(id) ?? undefined
  }
}
