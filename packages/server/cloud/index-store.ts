import { ApiError } from '@bangent/internal/http'
import { projectDefaultLimit, validProjectDefault } from '@bangent/protocol'
import type {
  Project,
  ProjectDefault,
  ProjectMemoryResult,
  SessionListEntry,
  SessionListEvent,
  SessionListPage,
  SessionResult,
  SessionSummary,
} from '@bangent/protocol'
import type { Context } from 'hono'
import { streamSSE } from 'hono/streaming'
import type { AuthEnv } from '../src/auth/http'
import { digest } from './workspace'

type ProjectRow = Pick<Project, 'id' | 'name' | 'path'>

export type Chat = {
  id: string
  project: string
  title: string
  manual: number
  archived: number
  shared: number
  running: number
  waiting: number
  scheduled: number
  prompted: number
  result: string | null
  outcome: SessionResult['outcome'] | null
  created: number
  updated: number
  deleted: number | null
}
export type Update = {
  scheduled?: boolean
  running?: boolean
  waiting?: boolean
  hasMessages?: boolean
  title?: string
  excerpt?: string
  result?: SessionResult
}
export const missing = () => new ApiError(404, 'session-not-found', 'Chat not found.')
export const invalid = (message: string) => new ApiError(400, 'invalid-body', message)
export const busy = () => new ApiError(409, 'project-busy', 'Wait for the running operation to finish.')
export const scrub = (text: string) =>
  text.replaceAll(
    /\b(?:sk-|gh[pousr]_|github_pat_)[\w-]{8,}|(?:token|password|secret|api[ _-]?key|authorization|密码|密钥|令牌)["']?\s*[:：=].*/gis,
    '[redacted]',
  )
export function summary(row: Chat): SessionSummary {
  return {
    id: row.id,
    project: row.project,
    title: row.title,
    ...(row.archived && { archived: true }),
    ...(row.shared && { shared: true }),
  }
}
function entry(row: Chat): SessionListEntry {
  return {
    ...summary(row),
    hasMessages: !!row.prompted,
    running: !!row.running,
    updatedAt: row.updated,
    ...(row.waiting && { waiting: true }),
    ...(row.result && row.outcome && { result: { id: row.result, outcome: row.outcome } }),
  }
}

// A chat belongs to one project bucket, the global archive (''), or neither.
// Maintain membership in SQLite so imports, undo and old Worker writes count too.
function installRail(sql: SqlStorage) {
  const add = `INSERT INTO chat_counts SELECT CASE WHEN NEW.archived THEN '' ELSE NEW.project END,1
    WHERE NEW.deleted IS NULL ON CONFLICT(bucket) DO UPDATE SET n=n+1;`
  const remove = `UPDATE chat_counts SET n=n-1 WHERE OLD.deleted IS NULL AND bucket=CASE WHEN OLD.archived THEN '' ELSE OLD.project END;`
  sql.exec(`CREATE INDEX IF NOT EXISTS chat_page ON chats(deleted,archived,updated DESC,created DESC,id DESC);
    CREATE INDEX IF NOT EXISTS project_page ON chats(project,deleted,archived,updated DESC,created DESC,id DESC);
    CREATE INDEX IF NOT EXISTS workbench ON chats(updated DESC) WHERE shared=0 AND deleted IS NULL AND archived=0 AND (waiting=1 OR scheduled=1);
    DROP INDEX IF EXISTS rail;
    DROP INDEX IF EXISTS by_project;
    CREATE TABLE IF NOT EXISTS chat_counts(bucket TEXT PRIMARY KEY,n INTEGER NOT NULL);
    CREATE TRIGGER IF NOT EXISTS chat_add AFTER INSERT ON chats BEGIN ${add} END;
    CREATE TRIGGER IF NOT EXISTS chat_remove AFTER DELETE ON chats BEGIN ${remove} END;
    CREATE TRIGGER IF NOT EXISTS chat_move AFTER UPDATE OF deleted,project,archived ON chats
      WHEN OLD.deleted IS NOT NEW.deleted OR OLD.project<>NEW.project OR OLD.archived<>NEW.archived
      BEGIN ${remove} ${add} END;`)
  if (!sql.exec("SELECT 1 FROM chat_counts WHERE bucket=''").toArray().length) {
    sql.exec(`INSERT OR REPLACE INTO chat_counts SELECT CASE WHEN archived THEN '' ELSE project END AS bucket,count(*)
      FROM chats WHERE deleted IS NULL GROUP BY bucket;
      INSERT OR IGNORE INTO chat_counts VALUES('',0)`)
  }
}

export class Index {
  readonly homeId: string
  private readonly listeners = new Set<(id: string) => void>()
  constructor(readonly sql: SqlStorage) {
    this.sql.exec(`CREATE TABLE IF NOT EXISTS settings(id TEXT PRIMARY KEY,value TEXT);
      CREATE TABLE IF NOT EXISTS logins(key TEXT PRIMARY KEY,csrf TEXT,generation TEXT,seen INTEGER,expires INTEGER);
      CREATE TABLE IF NOT EXISTS failures(ip TEXT PRIMARY KEY,n INTEGER,since INTEGER);
      CREATE TABLE IF NOT EXISTS pi_scope(id TEXT PRIMARY KEY,home INTEGER DEFAULT 0,trusted INTEGER DEFAULT 0,mount INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY,name TEXT UNIQUE);
      CREATE TABLE IF NOT EXISTS chats(id TEXT PRIMARY KEY,project TEXT,title TEXT,manual INTEGER DEFAULT 0,archived INTEGER DEFAULT 0,shared INTEGER DEFAULT 0,
        running INTEGER DEFAULT 0,waiting INTEGER DEFAULT 0,scheduled INTEGER DEFAULT 0,prompted INTEGER DEFAULT 0,result TEXT,outcome TEXT,created INTEGER,updated INTEGER,deleted INTEGER);
      CREATE TABLE IF NOT EXISTS briefs(project TEXT PRIMARY KEY,revision TEXT,body TEXT);
      CREATE TABLE IF NOT EXISTS preferences(id TEXT PRIMARY KEY,project TEXT,text TEXT);
      CREATE INDEX IF NOT EXISTS project_defaults ON preferences(project);
      CREATE TABLE IF NOT EXISTS memories(seq INTEGER PRIMARY KEY AUTOINCREMENT,source TEXT UNIQUE,excerpt TEXT,at INTEGER,note TEXT,due INTEGER);
      CREATE INDEX IF NOT EXISTS by_due ON memories(due);
      CREATE TABLE IF NOT EXISTS memory_budget(project TEXT PRIMARY KEY,day TEXT,calls INTEGER);
      CREATE TABLE IF NOT EXISTS skip_memory(source TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS notices(chat TEXT PRIMARY KEY,result TEXT,due INTEGER,expires INTEGER);
      CREATE TABLE IF NOT EXISTS usage(id TEXT,session TEXT,project TEXT,at INTEGER,provider TEXT,model TEXT,input INTEGER,output INTEGER,cacheRead INTEGER,cacheWrite INTEGER,cost REAL,PRIMARY KEY(session,id))`)
    installRail(this.sql)
    // Older Workers don't write scope. Backfill their rows on first open after
    // an upgrade or rollback, and keep checking visibility against the chat.
    if (!sql.exec('SELECT * FROM memories LIMIT 0').columnNames.includes('scope')) {
      sql.exec('ALTER TABLE memories ADD COLUMN scope TEXT')
    }
    sql.exec(`CREATE INDEX IF NOT EXISTS project_memory ON memories(scope,at DESC,seq DESC);
      UPDATE memories SET scope=(SELECT project FROM chats WHERE id=source) WHERE scope IS NULL`)
    // Home is reserved. Repair missing Homes on upgrade without renaming or adopting an unrelated project.
    this.homeId = sql.exec<{ id: string }>("SELECT id FROM projects WHERE name='Home'").toArray()[0]?.id ?? this.createProject('Home').id
    // Keep legacy rows consistent for rollback. Never transfer device consent from a different project.
    if (!sql.exec('SELECT 1 FROM pi_scope WHERE id=? AND home=1', this.homeId).toArray().length) {
      sql.exec('UPDATE pi_scope SET home=0,mount=0 WHERE home=1')
      sql.exec('INSERT INTO pi_scope(id,home) VALUES(?,1) ON CONFLICT(id) DO UPDATE SET home=1,mount=0', this.homeId)
      sql.exec("UPDATE settings SET value=? WHERE id='pi-revision'", crypto.randomUUID())
    }
  }

  projects() {
    return this.sql.exec<ProjectRow>("SELECT id,name,'/projects/' || name AS path FROM projects ORDER BY rowid").toArray()
  }
  project(id?: string) {
    const select = "SELECT id,name,'/projects/' || name AS path FROM projects"
    const item = (id === undefined ? this.sql.exec<ProjectRow>(`${select} ORDER BY rowid LIMIT 1`) : this.sql.exec<ProjectRow>(`${select} WHERE id=?`, id)).toArray()[0]
    if (!item) {
      throw new ApiError(400, 'invalid-project', 'Choose a current project.')
    }
    return item
  }
  createProject(value: unknown) {
    const name = typeof value === 'string' ? value.trim() : ''
    if (!name || name.length > 80 || /^[.]|[\\/:\p{C}]/u.test(name)) {
      throw new ApiError(400, 'invalid-project', 'Enter a valid project name.')
    }
    const id = crypto.randomUUID()
    if (!this.sql.exec('INSERT OR IGNORE INTO projects VALUES(?,?)', id, name).rowsWritten) {
      throw new ApiError(409, 'project-exists', 'Choose another project name.')
    }
    return this.project(id)
  }
  find(id: string) {
    return this.sql.exec<Chat>('SELECT * FROM chats WHERE id=?', id).toArray()[0]
  }
  chat(id: string) {
    const row = this.find(id)
    if (!row || row.deleted) {
      throw missing()
    }
    return row
  }
  create(project: string, title = '', prompted = false, id: string = crypto.randomUUID(), deleted: number | null = null) {
    const now = Date.now()
    this.sql.exec(
      'INSERT INTO chats(id,project,title,prompted,created,updated,deleted) VALUES(?,?,?,?,?,?,?)',
      id,
      project,
      title,
      Number(prompted),
      now,
      now,
      deleted,
    )
    if (!deleted) {
      this.changed(id)
    }
    return this.find(id)
  }
  update(id: string, patch: Update) {
    const row = this.chat(id)
    const title = !row.manual && patch.title ? scrub(patch.title).slice(0, 200) : row.title
    const scheduled = Number(patch.scheduled ?? row.scheduled)
    const waiting = Number(patch.waiting ?? row.waiting)
    const prompted = Number(patch.hasMessages ?? row.prompted)
    if (patch.running && row.running && !patch.result && !row.result && title === row.title &&
        scheduled === row.scheduled && waiting === row.waiting && prompted === row.prompted) {
      return
    }
    this.sql.exec(
      'UPDATE chats SET title=?,running=?,prompted=?,waiting=?,scheduled=?,result=?,outcome=?,updated=? WHERE id=?',
      title,
      Number(patch.running ?? row.running),
      prompted,
      waiting,
      scheduled,
      patch.result?.id ?? (patch.running ? null : row.result),
      patch.result?.outcome ?? (patch.running ? null : row.outcome),
      Date.now(),
      id,
    )
    if (patch.running === false) {
      const skip = this.sql.exec('DELETE FROM skip_memory WHERE source=?', id).rowsWritten
      if (!skip && patch.excerpt && !row.shared && !row.archived) {
        this.sql.exec(
          'INSERT OR REPLACE INTO memories(scope,source,excerpt,at,due) VALUES(?,?,?,?,?)',
          row.project,
          id,
          scrub(patch.excerpt).slice(0, 1500),
          Date.now(),
          Date.now() + 90_000,
        )
        this.sql.exec(
          `DELETE FROM memories WHERE seq IN (SELECT seq FROM memories WHERE scope=? ORDER BY at DESC,seq DESC LIMIT -1 OFFSET 50)`,
          row.project,
        )
      }
    }
    this.changed(id)
  }
  changed(id: string) {
    for (const listener of this.listeners) {
      listener(id)
    }
  }
  page(c: Context<AuthEnv>): SessionListPage {
    const { limit: raw = '30', scope = 'all', q = '', before, archived } = c.req.query()
    const limit = Number(raw)
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new ApiError(400, 'invalid-query', 'Invalid limit.')
    }
    const params: Array<number | string> = [Number(archived === '1')]
    let where = 'deleted IS NULL AND archived=?'
    if (scope !== 'all') {
      where += ' AND project=?'
      params.push(this.project(scope).id)
    }
    if (q.trim()) {
      where += ' AND instr(lower(title),?)>0'
      params.push(q.trim().toLowerCase())
    }
    if (before !== undefined) {
      const parts = /^(\d{1,16}):(\d{1,16}):([a-zA-Z0-9_-]{1,80})$/.exec(before)
      if (!parts) {
        throw new ApiError(400, 'invalid-cursor', 'Invalid chat list cursor.')
      }
      where += ' AND (updated,created,id)<(?,?,?)'
      params.push(Number(parts[1]), Number(parts[2]), parts[3])
    }
    const rows = this.sql
      .exec<Chat>(`SELECT * FROM chats WHERE ${where} ORDER BY updated DESC,created DESC,id DESC LIMIT ?`, ...params, limit + 1)
      .toArray()
    const last = rows[limit - 1]
    const counts = Object.fromEntries(
      this.sql.exec<{ bucket: string; n: number }>('SELECT bucket,n FROM chat_counts WHERE n>0').toArray().map((r) => [r.bucket, r.n]),
    )
    const archivedCount = counts[''] ?? 0
    delete counts['']
    return {
      sessions: rows.slice(0, limit).map(entry),
      counts,
      nextCursor: rows.length > limit ? `${last.updated}:${last.created}:${last.id}` : null,
      archivedCount,
    }
  }
  stream(c: Context<AuthEnv>) {
    return streamSSE(c, async (stream) => {
      const send = (e: SessionListEvent) => stream.writeSSE({ data: JSON.stringify(e) })
      const pending = new Set<string>()
      let wake: (() => void) | undefined
      const changed = (id: string) => {
        pending.add(id)
        wake?.()
      }
      this.listeners.add(changed)
      stream.onAbort(() => wake?.())
      const ping = setInterval(() => wake?.(), 20_000)
      try {
        await send({ type: 'ready' })
        while (!stream.aborted && !stream.closed) {
          if (!pending.size) {
            await new Promise<void>((r) => {
              wake = r
            })
          }
          if (!pending.size) {
            await stream.write(': ping\n\n')
          }
          for (const id of pending) {
            pending.delete(id)
            const row = this.find(id)
            await send(row && !row.deleted ? { type: 'upsert', session: entry(row) } : { type: 'remove', id })
          }
        }
      } finally {
        clearInterval(ping)
        this.listeners.delete(changed)
      }
    })
  }
  brief(project: string) {
    return (
      this.sql
        .exec<{ revision: string; body: string }>('SELECT revision,body FROM briefs WHERE project=?', project)
        .toArray()[0] ?? { revision: '', body: '' }
    )
  }
  saveBrief(project: string, previous: string, body: string) {
    if (this.brief(project).revision !== previous) {
      throw new ApiError(409, 'project-memory-changed', 'Reload the project brief before editing.')
    }
    if (body.length > 4000) {
      throw invalid('Keep the project brief under 4000 characters.')
    }
    if (!body.trim()) {
      this.sql.exec('DELETE FROM briefs WHERE project=?', project)
    } else {
      this.sql.exec('INSERT OR REPLACE INTO briefs VALUES(?,?,?)', project, crypto.randomUUID(), scrub(body.trim()))
    }
    return this.brief(project)
  }
  defaults(project: string) {
    return this.sql.exec<ProjectDefault>('SELECT id,text FROM preferences WHERE project=? ORDER BY rowid', project).toArray()
  }
  changeDefault(
    chat: Chat,
    change: { confirmed?: unknown; action?: unknown; id?: unknown; text?: unknown; expectedIds?: unknown },
  ) {
    const { project } = chat
    const { action, id, text, expectedIds } = change
    if (chat.shared || chat.archived || change.confirmed !== true) {
      throw invalid('Confirm in a private chat.')
    }
    const defaults = this.defaults(project)
    if (
      (expectedIds !== undefined || action === 'add') &&
      JSON.stringify(expectedIds) !== JSON.stringify(defaults.map((item) => item.id))
    ) {
      throw new ApiError(409, 'project-default-changed', 'Reload project defaults.')
    }
    if (action !== 'remove' && action !== 'add' && action !== 'replace') {
      throw invalid('Unknown preference change.')
    }
    if (action === 'add' && defaults.length >= projectDefaultLimit) {
      throw invalid('Too many defaults.')
    }
    if (action !== 'remove' && (typeof text !== 'string' || !validProjectDefault(text))) {
      throw invalid('Invalid project preference.')
    }
    if (action !== 'remove' && typeof text === 'string' && defaults.some((d) => d.id !== id && d.text === text.trim())) {
      throw invalid('This preference already exists.')
    }
    if (
      action !== 'add' &&
      (typeof id !== 'string' || !this.sql.exec('DELETE FROM preferences WHERE project=? AND id=?', project, id).rowsWritten)
    ) {
      throw new ApiError(409, 'project-default-changed', 'Reload project defaults.')
    }
    if (action !== 'remove' && typeof text === 'string') {
      this.sql.exec('INSERT INTO preferences VALUES(?,?,?)', crypto.randomUUID(), project, text.trim())
    }
    return { defaults: this.defaults(project) }
  }
  sources(project: string, except = '') {
    return this.sql
      .exec<{ source: string; excerpt: string; at: number; title: string; note: string | null }>(
        `SELECT source,excerpt,at,title,note FROM memories CROSS JOIN chats ON source=id AND project=scope
      WHERE scope=? AND deleted IS NULL AND shared=0 AND archived=0 AND id!=? ORDER BY at DESC,seq DESC LIMIT 50`,
        project,
        except,
      )
      .toArray()
  }
  async memory(project: string, binding: string): Promise<ProjectMemoryResult> {
    const rows = this.sources(project)
    if (!rows.length) {
      return { status: 'empty' }
    }
    const revision = await digest(new TextEncoder().encode(JSON.stringify([binding, project, rows])))
    const summary = rows.flatMap((row) => (row.note ? [row.note] : [])).join('\n\n')
    return {
      status: 'available',
      revision,
      memory: {
        summary,
        sources: rows.map(({ source, title, excerpt, at, note }) => ({
          source: `/s/${source}`,
          title: scrub(title),
          excerpt,
          at,
          integrated: !!note,
        })),
      },
    }
  }
}
