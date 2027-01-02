import { ApiError, readBodyWithLimit, readJson } from '@bangent/internal/http'
import { maxAttachmentBytes, projectDefaultLimit, validProjectDefault } from '@bangent/protocol'
import type { JsonObject, JsonValue } from '@bangent/protocol'
import type { Hono } from 'hono'
import type { AuthEnv } from '../src/auth/http'
import type { Attachments } from './attachments'
import type { Env } from './env'
import { busy, invalid, scrub } from './index-store'
import type { Index, Chat } from './index-store'
import { maxFileSize } from './workspace'

const array = (value: unknown): value is Array<JsonValue> => Array.isArray(value)
const object = (value: JsonValue): value is JsonObject => !!value && typeof value === 'object' && !Array.isArray(value)
const safeId = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(value)
const conflict = () => new ApiError(409, 'project-busy', 'Restore requires a new project and unused chat and attachment ids.')

export function archiveRoutes(app: Hono<AuthEnv>, env: Env, index: Index, uploads: Attachments, schedule: () => void) {
  const { sql } = index
  app.get('/api/projects/:project/export', async (c) => {
    const { id, name } = index.project(c.req.param('project'))
    const { files, version } = await env.WORKSPACES.getByName(id).manifest()
    const sessions = sql.exec<Chat>('SELECT * FROM chats WHERE project=? AND deleted IS NULL ORDER BY created,id', id).toArray()
    if (sessions.some((row) => row.running || row.waiting)) {
      throw busy()
    }
    return c.json({
      name,
      files,
      version,
      defaults: index.defaults(id).map((pref) => pref.text),
      brief: index.brief(id).body,
      sessions: sessions.map(({ id, updated }) => ({ id, updated })),
    })
  })
  app.get('/api/sessions/:id/export', async (c) => {
    const { id, updated } = index.chat(c.req.param('id'))
    const runtime = await env.RUNTIMES.getByName(id).backup()
    const row = index.chat(id)
    if (row.updated !== updated || row.running || row.waiting) {
      throw busy()
    }
    const { title, manual, prompted, archived, created } = row
    const attachments = uploads.all(id).map(({ id, filename, mediaType, size }) => ({ id, filename, mediaType, size }))
    const usage = sql
      .exec('SELECT id,at,provider,model,input,output,cacheRead,cacheWrite,cost FROM usage WHERE session=?', id)
      .toArray()
    const memory = sql
      .exec<{ excerpt: string; note: string | null }>('SELECT excerpt,note FROM memories WHERE source=?', id)
      .toArray()[0]
    return c.json({ id, title, manual, prompted, archived, created, updated, attachments, usage, ...memory, runtime })
  })
  app.post('/api/projects/import', async (c) => {
    const { name, defaults, brief, ids } = await readJson(c, 'Project archive')
    if (
      !Array.isArray(defaults) ||
      defaults.length > projectDefaultLimit ||
      !Array.isArray(ids) ||
      !ids.every(safeId) ||
      typeof brief !== 'string' ||
      brief.length > 20_000
    ) {
      throw invalid('Invalid project archive.')
    }
    const entries = defaults.filter((text): text is string => typeof text === 'string' && validProjectDefault(text))
    if (entries.length !== defaults.length || new Set(entries).size !== entries.length) {
      throw invalid('Invalid project preferences.')
    }
    if (ids.some((id) => index.find(id))) {
      throw conflict()
    }
    const project = index.createProject(name)
    if (brief) {
      sql.exec('INSERT INTO briefs VALUES(?,?,?)', project.id, crypto.randomUUID(), scrub(brief))
    }
    for (const text of entries) {
      sql.exec('INSERT INTO preferences VALUES(?,?,?)', crypto.randomUUID(), project.id, text)
    }
    return c.json({ project }, 201)
  })
  app.post('/api/projects/:project/import', async (c) => {
    const {
      id,
      title,
      manual,
      prompted,
      archived,
      created,
      updated,
      excerpt,
      note,
      runtime,
      usage = [],
    } = await readJson(c, 'Session archive', 'invalid-body', maxFileSize)
    if (
      !safeId(id) ||
      typeof title !== 'string' ||
      title.length > 500 ||
      typeof created !== 'number' ||
      typeof updated !== 'number' ||
      !Number.isSafeInteger(created) ||
      !Number.isSafeInteger(updated) ||
      !runtime ||
      typeof runtime !== 'object' ||
      Array.isArray(runtime) ||
      !array(usage)
    ) {
      throw invalid('Invalid session archive.')
    }
    const project = index.project(c.req.param('project')).id
    const existing = index.find(id)
    if (existing) {
      throw conflict()
    }
    index.create(project, title, !!prompted, id)
    sql.exec('UPDATE chats SET running=1,archived=?,manual=? WHERE id=?', Number(!!archived), Number(!!manual), id)
    try {
      await env.RUNTIMES.getByName(id).restore(runtime)
      for (const record of usage) {
        if (!object(record)) {
          throw invalid('Invalid usage record.')
        }
        const at = record.at
        const { id: call, provider, model, input, output, cacheRead, cacheWrite, cost } = record
        if (
          typeof call !== 'string' ||
          typeof provider !== 'string' ||
          typeof model !== 'string' ||
          typeof at !== 'number' ||
          typeof cost !== 'number' ||
          typeof input !== 'number' ||
          typeof output !== 'number' ||
          typeof cacheRead !== 'number' ||
          typeof cacheWrite !== 'number'
        ) {
          throw invalid('Invalid usage record.')
        }
        sql.exec(
          'INSERT OR IGNORE INTO usage VALUES(?,?,?,?,?,?,?,?,?,?,?)',
          call,
          id,
          project,
          at,
          provider,
          model,
          input,
          output,
          cacheRead,
          cacheWrite,
          cost,
        )
      }
      if (typeof excerpt === 'string' && !archived) {
        sql.exec(
          'INSERT OR REPLACE INTO memories(scope,source,excerpt,at,note) VALUES(?,?,?,?,?)',
          project,
          id,
          scrub(excerpt).slice(0, 1500),
          updated,
          typeof note === 'string' ? scrub(note).slice(0, 600) : null,
        )
      }
      sql.exec('UPDATE chats SET running=0,created=?,updated=? WHERE id=?', created, updated, id)
    } catch {
      sql.exec('DELETE FROM usage WHERE session=?', id)
      sql.exec('UPDATE chats SET running=0,deleted=-1 WHERE id=?', id)
      schedule()
      throw invalid('Could not restore this session. Check the format and transcript size.')
    } finally {
      index.changed(id)
    }
    return c.json({ id }, 201)
  })
  app.put('/api/sessions/:id/import/:attachment', async (c) => {
    const { filename, mediaType } = c.req.query()
    const attachment = c.req.param('attachment')
    if (!safeId(attachment) || !filename || typeof mediaType !== 'string') {
      throw invalid('Invalid attachment metadata.')
    }
    const bytes = await readBodyWithLimit(c.req.raw, maxAttachmentBytes).catch(() => {
      throw invalid('Invalid attachment size.')
    })
    const { id } = index.chat(c.req.param('id'))
    if (sql.exec('SELECT id FROM uploads WHERE id=?', attachment).toArray().length) {
      throw conflict()
    }
    return c.json(await uploads.add(id, filename, mediaType, bytes.length, bytes, attachment), 201)
  })
}
