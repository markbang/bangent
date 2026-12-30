import { paths, projectDefaultLimit } from '@bangent/protocol';
import type { SessionListPage } from '@bangent/protocol';
import type { Context } from 'hono';
import { rmSync } from 'node:fs'
import { receipts } from '../follow-ups/receipts'
import { continuous, control } from '../follow-ups/store'
import { validDefaultText } from '../pi/project-defaults'
import { ProjectError } from '../projects/projects'
import type { SessionQuery } from '../sessions/session-store'
import { formatPageCursor, parsePageCursor } from '../sessions/session-store'
import { ApiError, assertNoQuery, jsonCached, readJson } from '@bangent/internal/http'
import { maxDraftLength, sessionIdOf } from './context'
import type { AgentEnv, AgentRoutes, RouteDeps, SessionAccess } from './context'
import { workbench } from './workbench'

function validSnapshot(value: unknown): value is Array<string> {
  return Array.isArray(value) && value.length <= projectDefaultLimit && value.every(id => typeof id === 'string' && id.length > 0)
}

const maxTitleLength = 200
/** Sessions in one page of the rail; a client asks for more with the page's cursor. */
const pageSize = 30
const maxPageSize = 100

export function sessionRoutes(app: AgentRoutes, deps: RouteDeps, access: SessionAccess) {
  const { pi, sessions, deleted } = deps
  const { activity, ownerSessions, summary, listEntry, rail, rowOf } = access
  const { hosts, projects, trust } = pi

  app.get(paths.workbench, c => {
    c.header('cache-control', 'private, no-store')
    return c.json(workbench(new URL(c.req.url).searchParams, ownerSessions(c), deps, access))
  })

  /** The rail's page request: `scope` is a project id or `all`, `archived=1` the archive, `q` the search text. */
  function pageQuery(c: Context<AgentEnv>): SessionQuery {
    const rawLimit = c.req.query('limit')
    const limit = rawLimit === undefined ? pageSize : Number(rawLimit)
    if (!Number.isInteger(limit) || limit < 1 || limit > maxPageSize) {
      throw new ApiError(400, 'invalid-query', `"limit" must be a whole number from 1 to ${maxPageSize}.`)
    }
    const rawBefore = c.req.query('before')
    const before = rawBefore === undefined ? undefined : parsePageCursor(rawBefore)
    if (rawBefore !== undefined && before === undefined) {
      throw new ApiError(400, 'invalid-cursor', '"before" must be the cursor of an earlier page, not a session id.')
    }
    const scope = c.req.query('scope') ?? 'all'
    let cwd: string | undefined
    if (scope !== 'all') {
      try {
        cwd = projects.resolve(scope).path
      } catch (error) {
        if (error instanceof ProjectError) {throw new ApiError(400, 'invalid-project', error.message)}
        throw error
      }
    }
    const q = c.req.query('q')?.trim().toLowerCase() ?? ''
    return { archived: c.req.query('archived') === '1', ...(cwd !== undefined && { cwd }), ...(q !== '' && { q }), ...(before && { before }), limit }
  }

  app.get(paths.sessions, (c) => {
    const owner = ownerSessions(c)
    if (c.req.header('accept') === 'text/event-stream') {return rail.open(c, owner)}
    const page = owner.page(pageQuery(c))
    const { counts, archived } = owner.counts()
    const perProject: Record<string, number> = {}
    for (const { cwd, count } of counts) {
      const id = projects.idOf(cwd)
      perProject[id] = (perProject[id] ?? 0) + count
    }
    return jsonCached(c.req.raw, {
      sessions: page.rows.map(listEntry),
      nextCursor: page.next ? formatPageCursor(page.next) : null,
      counts: perProject,
      archivedCount: archived,
    } satisfies SessionListPage)
  })

  app.post(paths.sessions, async (c) => {
    const raw = await c.req.text()
    let project: unknown
    if (raw.trim() !== '') {
      try {
        const body: unknown = JSON.parse(raw)
        if (body !== null && typeof body === 'object' && 'project' in body) {project = body.project}
      } catch {
        throw new ApiError(400, 'invalid-body', 'Body must be empty or JSON: { "project"?: string }.')
      }
    }
    if (project !== undefined && typeof project !== 'string') {throw new ApiError(400, 'invalid-project', '"project" must be a project id from /api/projects.')}
    let path: string
    try {
      path = projects.resolve(project).path
    } catch (error) {
      if (error instanceof ProjectError) {throw new ApiError(400, 'invalid-project', error.message)}
      throw error
    }
    const owner = ownerSessions(c)
    activity.assertAvailable(path)
    const row = owner.create({ cwd: path })
    rail.changed(owner, row.id)
    return c.json({ session: summary(row) }, 201)
  })

  app.on(['GET', 'POST'], '/api/sessions/:id/follow-ups', async c => {
    c.header('cache-control', 'private, no-store')
    assertNoQuery(c)
    const change = c.req.method === 'POST' ? await readJson(c, '{ "id": string, "version": string, "action": "pause" | "resume" | "cancel" }') : undefined
    const row = rowOf(c)
    const queue = sessions.followUps
    if (!queue.context(row.id)?.admin) {throw new ApiError(404, 'session-not-found', 'Private chat not found.')}
    const delivered = receipts(row.piSessionFile, hosts.get(row.id))
    if (change) {
      const { id, version, action } = change
      if (Object.keys(change).length !== 3 || typeof id !== 'string' || !id || typeof version !== 'string' || !version ||
          (action !== 'pause' && action !== 'resume' && action !== 'cancel')) {
        throw new ApiError(400, 'invalid-body', 'Confirm one follow-up action with its current id and version.')
      }
      const watch = queue.list(row.id).find(job => job.id === id)
      if (!watch || !continuous(watch.plan) || !queue.change(row.id, id, version, action, delivered)) {
        throw new ApiError(409, 'pi-refused', 'Follow-up changed or ended. Refresh to see the latest state.')
      }
      rail.changed(ownerSessions(c), row.id)
    }
    const items = queue.visible(row.id, delivered).flatMap(job => control(job) ?? [])
    return c.json({ items })
  })

  app.post('/api/sessions/:id/result/ack', async (c) => {
    const row = rowOf(c)
    const { resultId } = await readJson(c, '{ "resultId": string }')
    if (typeof resultId !== 'string' || !/^[a-f0-9-]{36}$/.test(resultId)) {throw new ApiError(400, 'invalid-body', 'Send a result id from the transcript.')}
    const owner = ownerSessions(c)
    if (owner.acknowledgeResult(row.id, resultId)) {rail.changed(owner, row.id)}
    return c.body(null, 204)
  })

  function privateProject(c: Context<AgentEnv>, project: unknown) {
    const row = rowOf(c)
    if (typeof project === 'string' && !row.shared && !row.archived) {
      try {
        if (projects.resolve(project).path === row.cwd) {return row}
      } catch (error) {
        if (!(error instanceof ProjectError)) {throw error}
      }
    }
    throw new ApiError(409, 'invalid-project', 'Open a private chat in the selected project.')
  }

  app.post('/api/sessions/:id/trust', async (c) => {
    const { choice, project } = await readJson(c, '{ "choice": "trust" | "trust-parent" | "distrust" }')
    const row = project === undefined ? rowOf(c) : privateProject(c, project)
    if (choice !== 'trust' && choice !== 'trust-parent' && choice !== 'distrust') {throw new ApiError(400, 'invalid-body', '"choice" must be "trust", "trust-parent" or "distrust".')}
    await trust.decide(row.cwd, choice)
    return c.json({ ok: true })
  })

  app.on(['GET', 'PATCH'], '/api/sessions/:id/project-defaults', async (c) => {
    c.header('cache-control', 'no-store')
    const change = c.req.method === 'PATCH' ? await readJson(c, 'Confirm one addition, replacement or removal.') : undefined
    const project = c.req.query('project')
    const { cwd, id } = privateProject(c, project)
    const question = await trust.question(cwd)
    // Empty sessions can move or become shared while the trust check is in flight.
    const store = sessions.projectBrief(id, cwd)
    if (!store?.privateChat(id)) {throw new ApiError(409, 'invalid-project', 'Chat changed. Reopen project defaults.')}
    if (question) {
      if (change) {throw new ApiError(409, 'trust-required', 'Decide whether Pi may load this project first.')}
      return c.json({ trust: question })
    }
    if (change) {
      const { action, id: previous, text, expectedIds } = change
      const adding = action === 'add'
      const validText = action === 'remove' ? text === undefined :
        (adding || action === 'replace') && typeof text === 'string' && validDefaultText(text, pi.redact)
      if (change.confirmed !== true || !validText ||
          (adding ? previous !== undefined : typeof previous !== 'string' || !previous) ||
          (adding && expectedIds === undefined) || (expectedIds !== undefined && !validSnapshot(expectedIds))) {
        throw new ApiError(400, 'invalid-body', 'Confirm one removal or a single line of up to 200 characters without secrets. Include the current preference ids when adding.')
      }
      const outcome = store.changeDefault(id, typeof previous === 'string' ? previous : undefined,
        typeof text === 'string' ? text.trim() : undefined, expectedIds)
      if (outcome === 'duplicate') {throw new ApiError(400, 'invalid-body', 'This preference already exists.')}
      if (outcome === 'full') {throw new ApiError(409, 'project-default-changed', 'This project has 10 defaults. Replace or remove one first.')}
      if (outcome === 'changed') {throw new ApiError(409, 'project-default-changed', 'Project defaults changed. Check the current preferences.')}
    }
    return c.json({ defaults: store.defaults(id).map(item => ({ id: item.id, text: pi.redact(item.text) })) })
  })

  app.put('/api/sessions/:id/draft', async (c) => {
    const row = rowOf(c)
    const { draft } = await readJson(c, '{ "draft": string }', 'invalid-draft')
    if (typeof draft !== 'string' || draft.length > maxDraftLength) {throw new ApiError(400, 'invalid-draft', `"draft" must be a string of at most ${maxDraftLength} characters.`)}
    ownerSessions(c).saveDraft(row.id, draft)
    return c.json({ ok: true })
  })

  app.patch('/api/sessions/:id', async (c) => {
    let row = rowOf(c)
    const { title, project, archived, shared } = await readJson(c, '{ "title"?: string, "project"?: string, "archived"?: boolean, "shared"?: boolean }', 'invalid-body')
    if (shared !== undefined && typeof shared !== 'boolean') {throw new ApiError(400, 'invalid-body', '"shared" must be a boolean.')}
    if (archived !== undefined && typeof archived !== 'boolean') {throw new ApiError(400, 'invalid-body', '"archived" must be a boolean.')}
    if (title === undefined && project === undefined && archived === undefined && shared === undefined) {
      throw new ApiError(400, 'invalid-body', 'Send "title", "project", "archived" or "shared".')
    }
    if (title !== undefined && (typeof title !== 'string' || title.length > maxTitleLength)) {
      throw new ApiError(400, 'invalid-title', `"title" must be a string of at most ${maxTitleLength} characters; send "" to use the automatic title.`)
    }
    if (project !== undefined) {
      if (typeof project !== 'string') {throw new ApiError(400, 'invalid-project', '"project" must be a project id from /api/projects.')}
      let path: string
      try {
        path = projects.resolve(project).path
      } catch (error) {
        if (error instanceof ProjectError) {throw new ApiError(400, 'invalid-project', error.message)}
        throw error
      }
      if (path !== row.cwd) {
        activity.use(c.req.raw, path)
        if (row.hasMessages) {
          throw new ApiError(409, 'pi-refused', 'Cannot change the project of a session that has already started.')
        }
        await hosts.stop(row.id)
        if (row.piSessionFile?.endsWith('.jsonl')) {rmSync(row.piSessionFile, { force: true })}
        const moved = ownerSessions(c).setCwd(row.id, path)
        if (!moved) {throw new ApiError(409, 'pi-refused', 'Cannot change the project of a session that has already started.')}
        row = moved
      }
    }
    if (shared === true || archived === true) {pi.memory?.forget(ownerSessions(c).userId, row.cwd, row.id)}
    if (shared !== undefined) {
      const updated = ownerSessions(c).setShared(row.id, shared)
      if (!updated) {throw new ApiError(404, 'session-not-found', `No session ${row.id}.`)}
      row = updated
    }
    if (archived !== undefined) {
      const updated = ownerSessions(c).setArchived(row.id, archived)
      if (!updated) {throw new ApiError(404, 'session-not-found', `No session ${row.id}.`)}
      row = updated
    }
    if (title !== undefined) {
      const renamed = ownerSessions(c).rename(row.id, title)
      if (!renamed) {throw new ApiError(404, 'session-not-found', `No session ${row.id}.`)}
      row = renamed
    }
    rail.changed(ownerSessions(c), row.id)
    return c.json({ session: summary(row) })
  })

  /** The session leaves every list at once; its transcript stays until the restore window closes (ADR 0035). */
  app.delete('/api/sessions/:id', async (c) => {
    const row = rowOf(c)
    await hosts.stop(row.id)
    const owner = ownerSessions(c)
    pi.memory?.forget(owner.userId, row.cwd, row.id)
    const at = owner.markDeleted(row.id)
    if (at !== undefined) {deleted.deleted(row.id, at)}
    rail.changed(owner, row.id)
    return c.json({ ok: true })
  })

  app.post('/api/sessions/:id/restore', (c) => {
    assertNoQuery(c)
    const id = sessionIdOf(c)
    const owner = ownerSessions(c)
    const row = owner.restore(id)
    if (!row) {throw new ApiError(404, 'session-not-found', `Session ${id} is not deleted, or can no longer be restored.`)}
    deleted.restored(id)
    rail.changed(owner, id)
    return c.json({ session: summary(row) })
  })
}
