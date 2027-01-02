import { readJson } from '@bangent/internal/http'
import { paths } from '@bangent/protocol'
import type { Workbench } from '@bangent/protocol'
import type { Hono } from 'hono'
import type { AuthEnv } from '../src/auth/http'
import type { Env } from './env'
import { busy, invalid, missing, scrub, summary } from './index-store'
import type { Chat, Index } from './index-store'

export const grace = 30_000

export function sessionRoutes(app: Hono<AuthEnv>, env: Env, index: Index, schedule: () => void) {
  const { sql } = index
  const runtime = (id: string) => env.RUNTIMES.getByName(id)
  app.get(paths.sessions, (c) => (c.req.header('accept') === 'text/event-stream' ? index.stream(c) : c.json(index.page(c))))
  app.post(paths.sessions, async (c) => {
    const { project } = c.req.raw.body && c.req.header('content-length') !== '0' ? await readJson(c, 'Optional project id') : {}
    if (project !== undefined && typeof project !== 'string') {
      throw invalid('Expected a project id.')
    }
    return c.json({ session: summary(index.create(index.project(project).id)) }, 201)
  })
  app.get(paths.workbench, async (c) => {
    const result: Workbench = { waiting: [], followUps: [] }
    const project = c.req.query('project')
    if (project !== undefined) {
      index.project(project)
    }
    const rows = sql
      .exec<Chat>(
        'SELECT * FROM chats WHERE shared=0 AND deleted IS NULL AND archived=0 AND (waiting=1 OR scheduled=1) ORDER BY updated DESC',
      )
      .toArray()
    for (const row of rows) {
      if (project !== undefined && row.project !== project) {
        continue
      }
      const { dialog, followUps } = await runtime(row.id).workbench()
      const current = index.find(row.id)
      if (!current || current.deleted || current.shared || current.archived) {
        continue
      }
      const chat = { sessionId: row.id, title: scrub(current.title), project: current.project }
      if (dialog) {
        result.waiting.push({ ...chat, method: dialog.method, question: scrub(dialog.title).slice(0, 200) })
      }
      for (const item of followUps) {
        result.followUps.push({ ...chat, ...item, actions: [item.paused ? 'resume' : 'pause', 'cancel'] })
      }
    }
    return c.json(result)
  })
  app.post('/api/sessions/:id/restore', (c) => {
    const id = c.req.param('id')
    if (!sql.exec('UPDATE chats SET deleted=NULL WHERE id=? AND deleted>?', id, Date.now() - grace).rowsWritten) {
      throw missing()
    }
    index.changed(id)
    return c.json({ session: summary(index.chat(id)) })
  })
  app.use('/api/sessions/:id/*', async (c, next) => {
    const row = index.chat(c.req.param('id') ?? '')
    index.project(row.project)
    await next()
  })
  app.on(['GET', 'PATCH'], '/api/sessions/:id/project-defaults', async (c) => {
    const change = c.req.method === 'PATCH' ? await readJson(c, 'Confirm one preference change.') : undefined
    const row = index.chat(c.req.param('id'))
    if (row.shared || row.archived || c.req.query('project') !== row.project) {
      throw invalid('Open a private chat in this project.')
    }
    return c.json(change ? index.changeDefault(row, change) : { defaults: index.defaults(row.project) })
  })
  app.post('/api/sessions/:id/result/ack', async (c) => {
    const { resultId } = await readJson(c, 'Expected resultId.')
    if (typeof resultId !== 'string' || !resultId) {
      throw invalid('Expected resultId.')
    }
    const id = c.req.param('id')
    if (sql.exec('UPDATE chats SET result=NULL,outcome=NULL WHERE id=? AND result=?', id, resultId).rowsWritten) {
      index.changed(id)
    }
    return c.body(null, 204)
  })
  app.patch('/api/sessions/:id', async (c) => {
    const { title, project, archived, shared } = await readJson(c, 'Choose a title, project, or chat status.')
    const row = index.chat(c.req.param('id'))
    if (
      [title, project, archived, shared].every((x) => x === undefined) ||
      (title !== undefined && (typeof title !== 'string' || title.length > 200)) ||
      (project !== undefined && typeof project !== 'string') ||
      (shared !== undefined && typeof shared !== 'boolean') ||
      (archived !== undefined && typeof archived !== 'boolean')
    ) {
      throw invalid('Invalid chat properties.')
    }
    if (project !== undefined && project !== row.project) {
      if (row.prompted || row.running) {
        throw busy()
      }
      index.project(project)
    }
    if ((shared === true || archived === true) && row.running) {
      throw busy()
    }
    sql.exec(
      'UPDATE chats SET title=?,manual=?,project=?,shared=?,archived=? WHERE id=?',
      title ?? row.title,
      title === undefined ? row.manual : Number(!!title),
      project ?? row.project,
      Number(shared ?? row.shared),
      Number(archived ?? row.archived),
      row.id,
    )
    if (shared || archived) {
      sql.exec('DELETE FROM memories WHERE source=?', row.id)
    }
    index.changed(row.id)
    if (shared !== undefined || archived !== undefined || project !== undefined) {
      await runtime(row.id).refresh()
    }
    return c.json({ session: summary(index.chat(row.id)) })
  })
  app.delete('/api/sessions/:id', async (c) => {
    const row = index.chat(c.req.param('id'))
    if (row.running || row.waiting) {
      throw busy()
    }
    await runtime(row.id).stopBackground()
    const latest = index.chat(row.id)
    if (latest.running || latest.waiting) {throw busy()}
    sql.exec('UPDATE chats SET deleted=?,shared=0 WHERE id=?', Date.now(), row.id)
    sql.exec('DELETE FROM memories WHERE source=?', row.id)
    index.changed(row.id)
    schedule()
    return c.json({ ok: true })
  })
  app.post('/api/sessions/:id/:op{fork|clone}', async (c) => {
    const row = index.chat(c.req.param('id'))
    const fork = c.req.param('op') === 'fork'
    const entry = fork ? (await readJson(c, 'Expected entryId.')).entryId : undefined
    if (fork && (typeof entry !== 'string' || !entry)) {
      throw invalid('Select a fork point.')
    }
    const data = await runtime(row.id)
      .branch(typeof entry === 'string' ? entry : undefined)
      .catch(() => {
        throw busy()
      })
    const copy = index.create(index.chat(row.id).project, `${row.title} (${fork ? 'fork' : 'copy'})`, true)
    try {
      await runtime(copy.id).restore(data)
    } catch {
      sql.exec('UPDATE chats SET deleted=? WHERE id=?', Date.now() - grace, copy.id)
      index.changed(copy.id)
      schedule()
      throw busy()
    }
    return c.json({ session: summary(copy) }, 201)
  })
}
