import { Database } from 'bun:sqlite'
import type { HistoryEntry, SessionId, WorkspaceId } from './types'

const schema = `
CREATE TABLE workspaces (
  workspace TEXT PRIMARY KEY,
  root TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE workspace_bindings (
  workspace TEXT PRIMARY KEY REFERENCES workspaces(workspace),
  session TEXT NOT NULL,
  bound_at TEXT NOT NULL
);
CREATE TABLE history (
  workspace TEXT NOT NULL REFERENCES workspaces(workspace),
  seq INTEGER NOT NULL,
  kind TEXT NOT NULL,
  has_snapshot INTEGER NOT NULL,
  entry TEXT NOT NULL,
  PRIMARY KEY (workspace, seq)
);
CREATE TABLE rewind_intents (
  workspace TEXT PRIMARY KEY REFERENCES workspaces(workspace),
  intent TEXT NOT NULL
);
`

/** Version 2: the account a workspace belongs to; NULL for a workspace made before accounts, until a bind names its owner. */
const ownerColumn = `
ALTER TABLE workspaces ADD COLUMN user_id TEXT;
CREATE INDEX workspaces_user ON workspaces(user_id);
`

const migrations = [schema, ownerColumn]
const latestVersion = migrations.length

export type RewindPhase = 'staged' | 'carrying' | 'carried' | 'moved-old' | 'switched' | 'committed'

export type RewindIntent = {
  workspace: WorkspaceId
  seq: number
  root: string
  staging: string
  old: string
  carry: string
  carryList: string[]
  stagingId: string
  /** mtimes of the root and of every carry path's parent, in the old tree and in the new one. */
  dirTimes: { old: Record<string, string>; new: Record<string, string> }
  phase: RewindPhase
  /** Set once a live call starts rolling back; startup recovery then rolls back too, never forward. */
  rollingBack?: boolean
  /** The `before-rewind` checkpoint: its snapshot is written, its history row is committed with the rewind. */
  before: { entry: HistoryEntry; dir: string }
  entry: Omit<HistoryEntry, 'durationMs' | 'createdAt'>
  startedAt: number
}

/** Durable workspace state: one SQLite file in the data directory, WAL with synchronous=FULL. */
export class WorkspaceStore {
  readonly db: Database

  constructor(path: string) {
    this.db = new Database(path, { create: true, strict: true })
    this.db.run('PRAGMA journal_mode = WAL')
    this.db.run('PRAGMA synchronous = FULL')
    this.db.run('PRAGMA busy_timeout = 5000')
    this.db.run('PRAGMA foreign_keys = ON')
    const version = this.db.query<{ user_version: number }, []>('PRAGMA user_version').get()?.user_version ?? 0
    if (version > latestVersion) {
      throw new Error(`Workspace database ${path} is at schema version ${version}, newer than this server supports (${latestVersion}). Upgrade the server.`)
    }
    for (const [index, migration] of migrations.slice(version).entries()) {
      this.db.transaction(() => {
        this.db.run(migration)
        this.db.run(`PRAGMA user_version = ${version + index + 1}`)
      })()
    }
  }

  close(): void {
    this.db.close()
  }

  workspaceRoot(id: WorkspaceId): string | undefined {
    return this.db.query<{ root: string }, [string]>('SELECT root FROM workspaces WHERE workspace = ?').get(id)?.root
  }

  workspaces(): WorkspaceId[] {
    return this.db.query<{ workspace: string }, []>('SELECT workspace FROM workspaces ORDER BY workspace').all().map((r) => r.workspace)
  }

  owner(id: WorkspaceId): string | undefined {
    return this.db.query<{ user_id: string | null }, [string]>('SELECT user_id FROM workspaces WHERE workspace = ?').get(id)?.user_id ?? undefined
  }

  /** Records `owner` on a row without one; false if another account owns the row. A missing row is left alone. */
  claim(id: WorkspaceId, owner: string): boolean {
    const existing = this.owner(id)
    if (existing !== undefined) return existing === owner
    this.db.query('UPDATE workspaces SET user_id = ? WHERE workspace = ? AND user_id IS NULL').run(owner, id)
    return true
  }

  holder(id: WorkspaceId): SessionId | undefined {
    return this.db.query<{ session: string }, [string]>('SELECT session FROM workspace_bindings WHERE workspace = ?').get(id)?.session
  }

  /**
   * Creates the workspace row if needed and takes the binding; returns the existing holder instead when busy. With `owner`, a
   * new row records it and a row without one takes it; a row owned by another account is refused.
   */
  bind(id: WorkspaceId, root: string, holder: SessionId, owner?: string): { ok: true } | { ok: false; holder?: SessionId; root?: string; owner?: string } {
    return this.db.transaction(() => {
      const existingRoot = this.workspaceRoot(id)
      if (existingRoot !== undefined && existingRoot !== root) return { ok: false as const, root: existingRoot }
      const current = this.holder(id)
      if (current !== undefined && current !== holder) return { ok: false as const, holder: current }
      if (owner !== undefined && existingRoot !== undefined && !this.claim(id, owner)) return { ok: false as const, owner: this.owner(id) }
      const now = new Date().toISOString()
      if (existingRoot === undefined) this.db.query('INSERT INTO workspaces (workspace, root, created_at, user_id) VALUES (?, ?, ?, ?)').run(id, root, now, owner ?? null)
      if (current === undefined) this.db.query('INSERT INTO workspace_bindings (workspace, session, bound_at) VALUES (?, ?, ?)').run(id, holder, now)
      return { ok: true as const }
    })()
  }

  release(id: WorkspaceId, holder: SessionId): void {
    this.db.query('DELETE FROM workspace_bindings WHERE workspace = ? AND session = ?').run(id, holder)
  }

  nextSeq(id: WorkspaceId): number {
    const row = this.db.query<{ seq: number | null }, [string]>('SELECT MAX(seq) AS seq FROM history WHERE workspace = ?').get(id)
    const intent = this.intent(id)
    return Math.max(row?.seq ?? 0, intent?.seq ?? 0) + 1
  }

  append(entry: HistoryEntry, hasSnapshot: boolean): void {
    this.db
      .query('INSERT INTO history (workspace, seq, kind, has_snapshot, entry) VALUES (?, ?, ?, ?, ?)')
      .run(entry.workspace, entry.seq, entry.kind, hasSnapshot ? 1 : 0, JSON.stringify(entry))
  }

  history(id: WorkspaceId): HistoryEntry[] {
    return this.db
      .query<{ entry: string }, [string]>('SELECT entry FROM history WHERE workspace = ? ORDER BY seq')
      .all(id)
      .map((row) => JSON.parse(row.entry) as HistoryEntry)
  }

  entry(id: WorkspaceId, seq: number): { entry: HistoryEntry; hasSnapshot: boolean } | undefined {
    const row = this.db
      .query<{ entry: string; has_snapshot: number }, [string, number]>('SELECT entry, has_snapshot FROM history WHERE workspace = ? AND seq = ?')
      .get(id, seq)
    return row ? { entry: JSON.parse(row.entry) as HistoryEntry, hasSnapshot: row.has_snapshot === 1 } : undefined
  }

  latestSnapshot(id: WorkspaceId): number | undefined {
    return (
      this.db
        .query<{ seq: number }, [string]>("SELECT seq FROM history WHERE workspace = ? AND kind = 'checkpoint' AND has_snapshot = 1 ORDER BY seq DESC LIMIT 1")
        .get(id)?.seq ?? undefined
    )
  }

  snapshotSeqs(id: WorkspaceId): number[] {
    return this.db
      .query<{ seq: number }, [string]>('SELECT seq FROM history WHERE workspace = ? AND has_snapshot = 1 ORDER BY seq DESC')
      .all(id)
      .map((r) => r.seq)
  }

  markSnapshotDeleted(id: WorkspaceId, seq: number): void {
    this.db.query('UPDATE history SET has_snapshot = 0 WHERE workspace = ? AND seq = ?').run(id, seq)
  }

  forget(id: WorkspaceId): void {
    this.db.transaction(() => {
      this.db.query('DELETE FROM history WHERE workspace = ?').run(id)
      this.db.query('DELETE FROM rewind_intents WHERE workspace = ?').run(id)
      this.db.query('DELETE FROM workspaces WHERE workspace = ?').run(id)
    })()
  }

  intent(id: WorkspaceId): RewindIntent | undefined {
    const row = this.db.query<{ intent: string }, [string]>('SELECT intent FROM rewind_intents WHERE workspace = ?').get(id)
    return row ? (JSON.parse(row.intent) as RewindIntent) : undefined
  }

  intents(): RewindIntent[] {
    return this.db
      .query<{ intent: string }, []>('SELECT intent FROM rewind_intents')
      .all()
      .map((row) => JSON.parse(row.intent) as RewindIntent)
  }

  saveIntent(intent: RewindIntent): void {
    this.db.query('INSERT OR REPLACE INTO rewind_intents (workspace, intent) VALUES (?, ?)').run(intent.workspace, JSON.stringify(intent))
  }

  /** The commit of a rewind: both history rows and the intent marked committed, in one transaction. */
  commitRewind(before: HistoryEntry, entry: HistoryEntry, intent: RewindIntent): void {
    this.db.transaction(() => {
      this.append(before, true)
      this.append(entry, false)
      this.saveIntent(intent)
    })()
  }

  dropIntent(id: WorkspaceId): void {
    this.db.query('DELETE FROM rewind_intents WHERE workspace = ?').run(id)
  }
}
