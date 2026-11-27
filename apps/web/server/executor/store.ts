import { Database } from 'bun:sqlite'
import type { Exit, ProtocolInfo, RunInfo, Termination } from './types'

/** `migrations[v]` takes the database from schema version v to v + 1. */
const migrations = [`
CREATE TABLE runs (
  id TEXT PRIMARY KEY,
  pid INTEGER NOT NULL,
  pid_start INTEGER,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  exit TEXT,
  termination TEXT,
  stdout_bytes INTEGER NOT NULL DEFAULT 0,
  stdout_truncated INTEGER NOT NULL DEFAULT 0,
  stderr_bytes INTEGER NOT NULL DEFAULT 0,
  stderr_truncated INTEGER NOT NULL DEFAULT 0
);
`,
  'ALTER TABLE runs ADD COLUMN protocol TEXT',
]

type Row = {
  id: string
  pid: number
  pid_start: number | null
  started_at: number
  ended_at: number | null
  exit: string | null
  termination: string | null
  stdout_bytes: number
  stdout_truncated: number
  stderr_bytes: number
  stderr_truncated: number
  protocol: string | null
}

export type UnfinishedRun = { id: string; pid: number; pidStart: number | null }

/** Durable run records: no argv, environment or output, only identity, timing and results. */
export class RunStore {
  private readonly db: Database

  constructor(path: string) {
    this.db = new Database(path, { create: true, strict: true })
    this.db.run('PRAGMA journal_mode = WAL')
    this.db.run('PRAGMA synchronous = FULL')
    this.db.run('PRAGMA busy_timeout = 5000')
    const version = this.db.query<{ user_version: number }, []>('PRAGMA user_version').get()?.user_version ?? 0
    if (version > migrations.length) {
      throw new Error(`Executor database ${path} is at schema version ${version}, newer than this server supports (${migrations.length}). Upgrade the server.`)
    }
    this.db.transaction(() => {
      for (const step of migrations.slice(version)) this.db.run(step)
      this.db.run(`PRAGMA user_version = ${migrations.length}`)
    })()
  }

  close(): void {
    this.db.close()
  }

  insert(id: string, pid: number, pidStart: number | null, startedAt: number): void {
    this.db.query('INSERT INTO runs (id, pid, pid_start, started_at) VALUES (?, ?, ?, ?)').run(id, pid, pidStart, startedAt)
  }

  setTermination(id: string, termination: Termination): void {
    this.db.query('UPDATE runs SET termination = ? WHERE id = ?').run(JSON.stringify(termination), id)
  }

  finish(id: string, endedAt: number, exit: Exit, info: Pick<RunInfo, 'stdout' | 'stderr' | 'protocol'>): void {
    this.db
      .query(
        'UPDATE runs SET ended_at = ?, exit = ?, stdout_bytes = ?, stdout_truncated = ?, stderr_bytes = ?, stderr_truncated = ?, protocol = ? WHERE id = ?',
      )
      .run(
        endedAt,
        JSON.stringify(exit),
        info.stdout.bytes,
        info.stdout.truncated ? 1 : 0,
        info.stderr.bytes,
        info.stderr.truncated ? 1 : 0,
        info.protocol ? JSON.stringify(info.protocol) : null,
        id,
      )
  }

  interrupt(id: string, endedAt: number, exit: Exit): void {
    this.db.query('UPDATE runs SET ended_at = ?, exit = ? WHERE id = ? AND exit IS NULL').run(endedAt, JSON.stringify(exit), id)
  }

  unfinished(): UnfinishedRun[] {
    return this.db
      .query<{ id: string; pid: number; pid_start: number | null }, []>('SELECT id, pid, pid_start FROM runs WHERE exit IS NULL')
      .all()
      .map((r) => ({ id: r.id, pid: r.pid, pidStart: r.pid_start }))
  }

  get(id: string): RunInfo | undefined {
    const row = this.db.query<Row, [string]>('SELECT * FROM runs WHERE id = ?').get(id)
    if (!row) return undefined
    return {
      id: row.id,
      status: row.exit ? 'ended' : 'running',
      pid: row.pid,
      startedAt: row.started_at,
      endedAt: row.ended_at,
      exit: row.exit ? (JSON.parse(row.exit) as Exit) : null,
      termination: row.termination ? (JSON.parse(row.termination) as Termination) : null,
      stdout: { bytes: row.stdout_bytes, truncated: row.stdout_truncated === 1, text: null },
      stderr: { bytes: row.stderr_bytes, truncated: row.stderr_truncated === 1, text: null },
      protocol: row.protocol ? (JSON.parse(row.protocol) as ProtocolInfo) : null,
      memory: null,
    }
  }
}
