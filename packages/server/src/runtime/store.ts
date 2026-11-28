import { Database } from 'bun:sqlite'
import type { Exit } from '../executor'
import type { RuntimeLease, RuntimeMode, RuntimeRunInfo, RuntimeRunStatus } from './types'

/** `migrations[v]` takes the database from schema version v to v + 1. */
const migrations = [`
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
`,
  `
ALTER TABLE runs ADD COLUMN mode TEXT NOT NULL DEFAULT 'command';
ALTER TABLE runs ADD COLUMN parent_run_id TEXT;
CREATE TABLE leases (
  workspace TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  holder TEXT NOT NULL,
  project_root TEXT NOT NULL,
  acquired_at INTEGER NOT NULL
);
`,
]

export type RunRow = {
  id: string
  workspace: string
  project_root: string
  holder: string
  mode: RuntimeMode
  parent_run_id: string | null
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
    if (version > migrations.length) {
      throw new Error(`Runtime database ${path} is at schema version ${version}, newer than this server supports (${migrations.length}). Upgrade the server.`)
    }
    this.db.transaction(() => {
      for (const step of migrations.slice(version)) this.db.run(step)
      this.db.run(`PRAGMA user_version = ${migrations.length}`)
    })()
  }

  close(): void {
    this.db.close()
  }

  /** Inserts the run row; an `agent-host` run takes the workspace's lease in the same transaction. */
  insert(row: Pick<RunRow, 'id' | 'workspace' | 'project_root' | 'holder' | 'mode' | 'parent_run_id' | 'pre_seq' | 'started_at'>): void {
    this.db.transaction(() => {
      this.db
        .query("INSERT INTO runs (id, workspace, project_root, holder, mode, parent_run_id, status, pre_seq, started_at) VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?)")
        .run(row.id, row.workspace, row.project_root, row.holder, row.mode, row.parent_run_id, row.pre_seq, row.started_at)
      if (row.mode === 'agent-host') {
        this.db
          .query('INSERT INTO leases (workspace, run_id, holder, project_root, acquired_at) VALUES (?, ?, ?, ?, ?)')
          .run(row.workspace, row.id, row.holder, row.project_root, row.started_at)
      }
    })()
  }

  releaseLease(workspace: string, runId: string): void {
    this.db.query('DELETE FROM leases WHERE workspace = ? AND run_id = ?').run(workspace, runId)
  }

  lease(workspace: string): RuntimeLease | undefined {
    const row = this.db.query<LeaseRow, [string]>('SELECT * FROM leases WHERE workspace = ?').get(workspace)
    return row ? leaseOf(row) : undefined
  }

  leases(): RuntimeLease[] {
    return this.db.query<LeaseRow, []>('SELECT * FROM leases ORDER BY acquired_at').all().map(leaseOf)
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

  children(parentRunId: string): RunRow[] {
    return this.db.query<RunRow, [string]>('SELECT * FROM runs WHERE parent_run_id = ? ORDER BY started_at').all(parentRunId)
  }
}

type LeaseRow = { workspace: string; run_id: string; holder: string; project_root: string; acquired_at: number }

function leaseOf(row: LeaseRow): RuntimeLease {
  return { workspace: row.workspace, runId: row.run_id, holder: row.holder, projectRoot: row.project_root, acquiredAt: row.acquired_at }
}
