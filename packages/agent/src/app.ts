import { createSessionView, formatCursor, maxAttachmentChunkBytes, maxFileChecks, parseCursor, paths } from '@bangent/protocol';
import type { ImageContent, SessionHistory, SessionListEntry, SessionListPage, SessionSnapshot, SessionSummary, TraceHistory, TraceSnapshot, UiAnswer } from '@bangent/protocol';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { streamSSE } from 'hono/streaming'
import { realpathSync, readFileSync, rmSync } from 'node:fs'
import { AttachmentTooLargeError, InvalidUploadError, MAX_ATTACHMENT_BYTES, UnknownAttachmentSessionError, UnknownUploadError, UploadOffsetError } from './attachments/attachment-store';
import type { AttachmentStore } from './attachments/attachment-store';
import { InvalidFileQueryError, listDirectory, listFiles } from './files/list-files'
import { previewable, readPreview } from './files/preview'
import { healthOf } from './health'
import { AgentFileError } from './pi/agent-dir'
import { LiveSessionError } from './pi/live-session';
import type { LiveSession } from './pi/live-session';
import { projectTranscripts } from './pi/runtime'
import { ProjectActivity } from './projects/project-activity'
import { ProjectError, ProjectExistsError } from './projects/projects'
import type { PiService } from './service'
import { sharedSession } from './sessions/shared-session'
import { compactMessage, lightRecord, pageBytes, pageStart, summaryPage, summaryView, traceDetails } from './sessions/transcript-page'
import { createTranscriptSearch, parseSearch, searchBodyBytes } from './sessions/transcript-search'
import { sessionListStream } from './sessions/list-stream'
import type { OwnerSessions, SessionQuery, SessionRow, SessionStore } from './sessions/session-store'
import { formatPageCursor, parsePageCursor } from './sessions/session-store'
import { SettingsInputError } from './settings/input'
import { dayFormat } from './usage/usage-store'
import type { UsageStore } from './usage/usage-store'

import { ApiError, assertNoQuery, BodyTooLargeError, finishRoutes, jsonCached, readBodyWithLimit, readJson } from '@bangent/internal/http'
import { authorized, ownerHeader } from '@bangent/internal/agent-link'

export type AgentEnv = { Variables: { owner: string } }

const sessionIdPattern = /^[A-Za-z0-9_-]{1,80}$/
const requestIdPattern = /^[A-Za-z0-9_.:-]{1,128}$/
/** A client's id for one submission, a prompt or a `!` command. */
const submissionIdPattern = /^[a-zA-Z0-9_-]{1,64}$/
const maxPromptLength = 200_000
const maxDraftLength = 100_000
const maxTitleLength = 200
/** Sessions in one page of the rail; a client asks for more with the page's cursor. */
const pageSize = 30
const maxPageSize = 100
/** Room for the multipart boundary and headers around a file at the size limit. */
const multipartOverhead = 64 * 1024
const imageTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

function removeTranscript(file: string): void {
  try {
    if (realpathSync(file) !== file) {throw new ProjectError('A transcript path contains a symbolic link.')}
    rmSync(file)
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {throw error}
  }
}

function contentDisposition(filename: string): string {
  const ascii = filename.replaceAll(/[^\u0020-\u007E]/g, '_').replaceAll(/["\\]/g, '_')
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`
}

const tooLarge = (size: number) =>
  new ApiError(413, 'attachment-too-large', `The file is ${(size / (1024 * 1024)).toFixed(1)} MB; the maximum is ${MAX_ATTACHMENT_BYTES / (1024 * 1024)} MB.`)

const chunkTooLarge = () =>
  new ApiError(413, 'attachment-too-large', `A chunk is at most ${(maxAttachmentChunkBytes / (1024 * 1024)).toFixed(1)} MB; send the file in chunks.`)

const userOf = (c: Context<AgentEnv>) => c.get('owner')

const reference = (sessionId: string, attachment: { id: string; filename: string; mediaType: string; size: number }) => ({
  id: attachment.id,
  filename: attachment.filename,
  mediaType: attachment.mediaType,
  size: attachment.size,
  url: paths.attachment(sessionId, attachment.id),
})

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

const specOf = (row: SessionRow) => ({ cwd: row.cwd, ...(row.piSessionFile && { sessionFile: row.piSessionFile }) })

/** The cursor of the page before one that starts at Pi message `start`; `null` when that page is the first. */
const beforeCursor = (epoch: string, start: number) => (start > 0 ? formatCursor({ epoch, seq: start }) : null)

const staleTranscript = () => new ApiError(409, 'stale-cursor', 'The transcript changed; load its snapshot again.')

/** Settings errors are the user's to fix: bad input, or a file of Pi's the server will not rewrite. Neither quotes a key. */
const settingsChange = async <T>(change: Promise<T>) => {
  try {
    return await change
  } catch (error) {
    if (error instanceof SettingsInputError) {throw new ApiError(400, 'invalid-settings', error.message)}
    if (error instanceof AgentFileError) {throw new ApiError(409, 'invalid-settings-file', error.message)}
    throw error
  }
}

/** Pi refused what was asked, or is busy; its own words go back. */
async function piCall<T>(call: () => T | Promise<T>): Promise<T> {
  try {
    return await call()
  } catch (error) {
    if (error instanceof LiveSessionError) {throw new ApiError(409, 'pi-refused', error.message)}
    throw error
  }
}

export type AgentAppOptions = {
  authorization: string
  pi: PiService
  sessions: SessionStore
  attachments: AttachmentStore
  usage: UsageStore
  /** Interval of the `: ping` SSE comment that keeps idle proxies and Bun from closing a quiet stream. */
  heartbeatMs?: number
  /** Maximum queued events per SSE connection before sending `bangent_reset` and closing. */
  sseQueueLimit?: number
}

export function createAgentApp({ authorization, pi, sessions, attachments, usage, heartbeatMs = 15_000, sseQueueLimit = 1000 }: AgentAppOptions) {
  const app = new Hono<AgentEnv>()
  const { hosts, projects, trust, settings } = pi
  const search = createTranscriptSearch()

  app.get('/health', (c) => {
    const ok = healthOf(pi.config).healthy
    return c.json({ ok }, ok ? 200 : 503)
  })
  app.use('*', async (c, next) => {
    if (!authorized(c.req.header('authorization'), authorization)) {return c.body(null, 401)}
    await next()
  })
  app.get('/api/shared/sessions/:id', (c) => {
    const id = c.req.param('id')
    c.header('cache-control', 'no-store')
    const row = sessions.shared(id)
    if (!row) {throw new ApiError(404, 'session-not-found', 'Shared session not found.')}
    const host = hosts.get(id)
    return c.json(sharedSession(row, host?.sessionFile === row.pi_session_file ? host?.view : undefined, {
      attachmentsRoot: attachments.root,
      hasAttachment: (sessionId, attachmentId) => attachments.has(sessionId, attachmentId),
    }))
  })
  app.use('*', async (c, next) => {
    const owner = c.req.header(ownerHeader)
    if (!owner) {return c.body(null, 401)}
    c.set('owner', owner)
    await next()
  })

  app.get(paths.config, async (c) => jsonCached(c.req.raw, await settings.config()))

  app.get(paths.settings, async (c) => jsonCached(c.req.raw, await settings.view()))

  app.get(paths.settingsDiagnostics, async (c) => {
    c.header('cache-control', 'no-store')
    try {
      return c.json(await settings.diagnostics({ signal: c.req.raw.signal }))
    } catch (error) {
      if (c.req.raw.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
        return c.body(null, 503)
      }
      throw error
    }
  })

  app.put('/api/settings/providers/:id', async (c) => {
    assertNoQuery(c)
    const body = await readJson(c, '{ "apiKey"?: string, "config"?: object }', 'invalid-settings')
    return c.json(await settingsChange(settings.setProvider(c.req.param('id'), body)))
  })

  app.delete('/api/settings/providers/:id', async (c) => {
    assertNoQuery(c)
    return c.json(await settingsChange(settings.removeProvider(c.req.param('id'))))
  })

  app.put(paths.settingsModel, async (c) => {
    const body = await readJson(c, '{ "provider": string, "model": string, "thinking"?: string }', 'invalid-settings')
    return c.json(await settingsChange(settings.setModel(body)))
  })

  app.put(paths.settingsModelOverrides, async (c) => {
    const body = await readJson(c, '{ "modelOverrides": object }', 'invalid-settings')
    return c.json(await settingsChange(settings.setModelOverrides(body)))
  })

  app.get(paths.extensions, async (c) => c.json({ extensions: await settingsChange(settings.extensions()) }))

  app.on(['POST', 'DELETE'], paths.extensions, async (c) => {
    assertNoQuery(c)
    const { name } = await readJson(c, '{ "name": string }', 'invalid-settings')
    if (typeof name !== 'string') {throw new ApiError(400, 'invalid-settings', '"name" must be an npm package name.')}
    if (c.req.method === 'POST') {
      return c.json({ extensions: await settingsChange(settings.addExtension(name)) }, 201)
    }
    return c.json({ extensions: await settingsChange(settings.removeExtension(name)) })
  })

  app.get('/api/usage', (c) => {
    const timeZone = c.req.query('tz') ?? 'UTC'
    try {
      dayFormat(timeZone)
    } catch {
      throw new ApiError(400, 'invalid-query', `${JSON.stringify(timeZone)} is not an IANA time zone, such as Asia/Shanghai.`)
    }
    return jsonCached(c.req.raw, usage.report(userOf(c), timeZone, (cwd) => projects.idOf(cwd)))
  })

  app.get(paths.projects, (c) => jsonCached(c.req.raw, { root: projects.root, projects: projects.list() }))

  app.post(paths.projects, async (c) => {
    const { name } = await readJson(c, '{ "name": string }', 'invalid-project')
    if (typeof name !== 'string') {throw new ApiError(400, 'invalid-project', '"name" must be a project directory name.')}
    try {
      return c.json({ project: projects.create(name) }, 201)
    } catch (error) {
      if (error instanceof ProjectExistsError) {throw new ApiError(409, 'project-exists', error.message)}
      if (error instanceof ProjectError) {throw new ApiError(400, 'invalid-project', error.message)}
      throw error
    }
  })

  const activity = new ProjectActivity()
  app.use('/api/sessions/*', async (c, next) => {
    try { await next() } finally { activity.done(c.req.raw) }
  })

  const ownerSessions = (c: Context<AgentEnv>): OwnerSessions => sessions.forOwner(userOf(c))

  const summary = (row: SessionRow): SessionSummary => ({ id: row.id, title: row.title, project: projects.idOf(row.cwd), ...(row.archived && { archived: true }), ...(row.shared && { shared: true }) })

  const listEntry = (row: SessionRow): SessionListEntry => ({ ...summary(row), hasMessages: row.hasMessages, running: hosts.get(row.id)?.active ?? false, updatedAt: row.updatedAt })
  const rail = sessionListStream(listEntry, heartbeatMs)
  const observe = (live: LiveSession, owner: OwnerSessions, id: string) => { live.onActivityChange = () => rail.changed(owner, id) }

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

  app.delete('/api/projects/:projectId', async (c) => {
    assertNoQuery(c)
    const owner = ownerSessions(c)
    try {
      const target = projects.prepareRemoval(c.req.param('projectId'), [pi.agentDir, attachments.root, ...(pi.protectedPaths ?? [])])
      await activity.deleting(target.path, async () => {
        if (sessions.hasForeignSessions(target.path, owner.userId)) {throw new ApiError(403, 'not-owner', 'This project contains another account\'s sessions.')}
        const rows = owner.list().filter(row => row.cwd === target.path)
        if (rows.some(row => hosts.unavailableForDeletion(row.id)) || sessions.runsInFlight().some(run => run.cwd === target.path)) {
          throw new ApiError(409, 'project-busy', 'Stop running work in this project before deleting it.')
        }
        await Promise.all(rows.map(row => hosts.stop(row.id)))
        const files = new Set(await projectTranscripts(target.path, pi.agentDir))
        for (const row of rows) {if (row.piSessionFile?.endsWith('.jsonl')) {files.add(row.piSessionFile)}}
        await trust.forget(target.path)
        target.verify()
        for (const file of files) {
          if (!sessions.transcriptUsedElsewhere(file, target.path)) {removeTranscript(file)}
        }
        for (const row of rows) {
          attachments.removeSession(row.id)
        }
        target.remove()
        for (const row of rows) {
          owner.delete(row.id)
          rail.changed(owner, row.id)
        }
      })
    } catch (error) {
      if (error instanceof ProjectError) {throw new ApiError(400, 'invalid-project', error.message)}
      throw error
    }
    return c.body(null, 204)
  })

  function rowOf(c: Context<AgentEnv>): SessionRow {
    const id = c.req.param('id') ?? ''
    if (!sessionIdPattern.test(id)) {throw new ApiError(400, 'invalid-session-id', `Session id ${JSON.stringify(id)} must match ${sessionIdPattern.source}.`)}
    const row = ownerSessions(c).get(id)
    if (!row) {throw new ApiError(404, 'session-not-found', `No session ${id}.`)}
    activity.use(c.req.raw, row.cwd)
    return row
  }

  /** The session's Pi, started if needed; the session keeps the file Pi named, so the next Pi resumes it. */
  async function ensure(c: Context<AgentEnv>, row: SessionRow): Promise<LiveSession> {
    const live = await hosts.ensure(row.id, specOf(row))
    observe(live, ownerSessions(c), row.id)
    if (live.sessionFile && live.sessionFile !== row.piSessionFile) {sessions.setPiSessionFile(row.id, live.sessionFile)}
    return live
  }

  /** `ensure`, after asking about trust: a project with trust-gated files and no decision is asked about first. */
  async function hostOf(c: Context<AgentEnv>, row: SessionRow): Promise<LiveSession> {
    if (!hosts.get(row.id) && (await trust.question(row.cwd))) {throw new ApiError(409, 'trust-required', `Decide whether Pi may load the project files of ${row.cwd} first.`)}
    try {
      return await ensure(c, row)
    } catch (error) {
      throw new ApiError(503, 'pi-unavailable', message(error))
    }
  }

  /** The session's Pi only if it is up: answering a dialog or stopping never starts one. */
  const liveOf = (row: SessionRow) => hosts.get(row.id)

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

  app.get('/api/sessions/:id', async (c) => {
    const row = rowOf(c)
    const base = { session: { ...summary(row), cwd: row.cwd }, draft: row.draft }
    const empty = { ...base, view: createSessionView(), cursor: null, history: { before: null } }
    const question = hosts.get(row.id) ? undefined : await trust.question(row.cwd)
    if (question) {return c.json({ ...empty, trust: question } satisfies SessionSnapshot)}
    try {
      const live = await ensure(c, row)
      const { messages, tools } = live.view
      if (c.req.query('trace') === 'summary') {
        const page = summaryPage(messages, messages.length)
        return c.json({
          ...base,
          view: { ...summaryView(live.view), messages: page.messages },
          cursor: live.cursor,
          history: { before: beforeCursor(live.transcriptEpoch, page.start) },
          traceEpoch: live.transcriptEpoch,
        } satisfies TraceSnapshot)
      }
      const compact = c.req.query('compact') === '1'
      const start = pageStart(messages, messages.length, pageBytes, compact)
      const page = messages.slice(start)
      const saved = compact ? new Set(page.flatMap((entry) => entry.role === 'toolResult' ? [entry.toolCallId] : [])) : undefined
      return c.json({
        ...base,
        view: {
          ...live.view,
          messages: compact ? page.map(compactMessage) : page,
          // Keep unsaved live results; saved calls already have a deferred result in the transcript.
          tools: saved ? Object.fromEntries(Object.entries(tools).map(([id, run]) => [id, saved.has(id) ? {
            toolCallId: run.toolCallId, toolName: run.toolName, args: undefined, running: run.running, durationMs: run.durationMs,
          } : run])) : tools,
        },
        cursor: live.cursor,
        history: { before: beforeCursor(live.epoch, start) },
        traceEpoch: live.transcriptEpoch,
      } satisfies SessionSnapshot)
    } catch (error) {
      return c.json({ ...empty, view: createSessionView({ host: { status: 'exited', error: message(error) } }) } satisfies SessionSnapshot)
    }
  })

  app.post('/api/sessions/:id/search', async (c) => {
    c.header('cache-control', 'no-store')
    const row = rowOf(c)
    if (new URL(c.req.url).search !== '') {throw new ApiError(400, 'invalid-query', 'Send search parameters in the JSON body, not in the URL.')}
    const body = parseSearch(await readJson(c, '{ "query": string, "cursor"?: string, "view"?: "compact" | "summary" }', 'invalid-body', searchBodyBytes))
    const live = liveOf(row)
    if (!live) {
      if (body.cursor !== undefined) {throw staleTranscript()}
      throw new ApiError(503, 'pi-unavailable', 'Open the session and load its snapshot before searching.')
    }
    return c.json(search({ sessionId: row.id, epoch: live.epoch, traceEpoch: live.transcriptEpoch, messages: live.view.messages }, body))
  })

  app.get('/api/sessions/:id/history', async (c) => {
    const row = rowOf(c)
    const raw = c.req.query('before')
    const cursor = raw === undefined ? undefined : parseCursor(raw)
    if (!cursor) {throw new ApiError(400, 'invalid-cursor', 'Send ?before= with the `history.before` cursor of the page to load the one before it.')}
    const traceEpoch = c.req.query('traceEpoch')
    const live = traceEpoch === undefined ? await ensure(c, row) : liveOf(row)
    if (!live || (traceEpoch !== undefined && traceEpoch !== live.transcriptEpoch)) {throw staleTranscript()}
    const { messages } = live.view
    const summary = c.req.query('trace') === 'summary'
    const epoch = summary ? live.transcriptEpoch : live.epoch
    if (cursor.epoch !== epoch || cursor.seq > messages.length) {throw staleTranscript()}
    if (summary) {
      const page = summaryPage(messages, cursor.seq)
      return c.json({ messages: page.messages, before: beforeCursor(epoch, page.start) } satisfies TraceHistory)
    }
    const compact = c.req.query('compact') === '1'
    const start = pageStart(messages, cursor.seq, pageBytes, compact)
    const page = messages.slice(start, cursor.seq)
    return c.json({ messages: compact ? page.map(compactMessage) : page, before: beforeCursor(live.epoch, start) } satisfies SessionHistory)
  })

  app.get('/api/sessions/:id/trace', async (c) => {
    const row = rowOf(c)
    const from = parseCursor(c.req.query('from') ?? '')
    const rawEnd = c.req.query('end') ?? ''
    const end = Number(rawEnd)
    if (!from || !/^\d{1,15}$/.test(rawEnd) || end <= from.seq) {
      throw new ApiError(400, 'invalid-query', 'Send the trace cursor in ?from= and the exclusive message index in ?end=.')
    }
    const live = await hostOf(c, row)
    const { messages } = live.view
    if (from.epoch !== live.transcriptEpoch || end > messages.length) {
      throw new ApiError(409, 'stale-cursor', 'The transcript changed; load its snapshot again.')
    }
    return c.json(traceDetails(messages, from.seq, end))
  })

  app.get('/api/sessions/:id/tool-result', async (c) => {
    const row = rowOf(c)
    const id = c.req.query('call')
    if (!id) {throw new ApiError(400, 'invalid-query', 'Send the tool call ID in ?call=.')}
    const { messages } = (await hostOf(c, row)).view
    for (let i = messages.length - 1; i >= 0; i--) {
      const entry = messages[i]
      if (entry.role === 'toolResult' && entry.toolCallId === id) {
        return c.json({ content: entry.content, details: entry.details })
      }
    }
    throw new ApiError(404, 'not-found', 'No output for that tool call in this session.')
  })

  app.get('/api/sessions/:id/events', (c) => {
    const row = rowOf(c)
    const raw = c.req.header('last-event-id') ?? c.req.query('cursor')
    const cursor = raw === undefined || raw === '' ? undefined : parseCursor(raw)
    if (raw !== undefined && raw !== '' && !cursor) {throw new ApiError(400, 'invalid-cursor', `Cursor ${JSON.stringify(raw)} must be "<epoch>:<seq>".`)}
    const live = hosts.get(row.id)
    const compact = c.req.query('compact') === '1'
    const summary = c.req.query('trace') === 'summary'
    const response = streamSSE(c, async (sse) => {
      const reset = () => sse.writeSSE({ data: JSON.stringify({ type: 'bangent_reset' }) })
      const backlog = live && cursor && cursor.epoch === live.epoch ? live.since(cursor.seq) : 'reset'
      if (backlog === 'reset' || !live || backlog.length > sseQueueLimit) {return void (await reset().catch(() => {}))}
      const queue = [...backlog]
      let wake: (() => void) | undefined
      let open = true
      let overflowed = false
      let unsubscribe: (() => void) | undefined
      let heartbeat: ReturnType<typeof setInterval> | undefined
      const close = () => {
        if (!open) {return}
        open = false
        if (heartbeat !== undefined) {clearInterval(heartbeat); heartbeat = undefined}
        if (unsubscribe) {const stop = unsubscribe; unsubscribe = undefined; stop()}
        wake?.()
      }
      unsubscribe = live.subscribe((entry) => {
        if (!open || overflowed) {return}
        if (queue.length >= sseQueueLimit) {
          overflowed = true
          queue.length = 0
          if (unsubscribe) {const stop = unsubscribe; unsubscribe = undefined; stop()}
          wake?.()
          return
        }
        queue.push(entry)
        wake?.()
      })
      sse.onAbort(close)
      heartbeat = setInterval(() => {
        if (!open) {return}
        void sse.write(': ping\n\n').catch(close)
      }, heartbeatMs)
      try {
        while (open) {
          if (overflowed) {
            await reset().catch(() => {})
            break
          }
          const entry = queue.shift()
          if (!entry) {
            await new Promise<void>((resolve) => { wake = resolve })
            wake = undefined
            continue
          }
          if ((compact || summary) && entry.record.type === 'bangent_messages') {await reset(); break}
          const record = summary ? lightRecord(entry.record) : entry.record
          if (record) {await sse.writeSSE({ id: formatCursor({ epoch: live.epoch, seq: entry.seq }), data: JSON.stringify(record) })}
          if (entry.record.type === 'bangent_moved') {break}
          if (entry.record.type === 'bangent_host' && entry.record.status === 'exited') {
            await reset()
            break
          }
        }
      } catch {
        close()
      } finally {
        close()
      }
    })
    // After streamSSE, which sets its own `no-cache`: proxies and CDNs must neither compress nor buffer the stream.
    response.headers.set('cache-control', 'no-cache, no-transform')
    response.headers.set('x-accel-buffering', 'no')
    return response
  })

  app.post('/api/sessions/:id/prompt', async (c) => {
    const row = rowOf(c)
    const { text = '', attachments: ids = [], behavior, requestId } = await readJson(c, '{ "text": string, "attachments"?: string[], "behavior"?: "steer" | "followUp" }')
    if (requestId !== undefined && (typeof requestId !== 'string' || !submissionIdPattern.test(requestId))) {throw new ApiError(400, 'invalid-body', 'Invalid prompt requestId.')}
    if (typeof text !== 'string' || text.length > maxPromptLength) {throw new ApiError(400, 'invalid-body', `"text" must be a string of at most ${maxPromptLength} characters.`)}
    if (!Array.isArray(ids) || ids.length > 20 || !ids.every((id) => typeof id === 'string')) {throw new ApiError(400, 'invalid-body', '"attachments" must be at most 20 attachment ids.')}
    if (behavior !== undefined && behavior !== 'steer' && behavior !== 'followUp') {throw new ApiError(400, 'invalid-body', '"behavior" must be "steer" or "followUp".')}
    if (text.trim() === '' && ids.length === 0) {throw new ApiError(400, 'invalid-body', 'Send some text or an attachment.')}
    const files = (ids).map((id) => {
      const stored = attachments.get(row.id, id)
      if (!stored) {throw new ApiError(404, 'attachment-not-found', `No attachment ${id} in session ${row.id}.`)}
      return stored
    })
    const images: Array<ImageContent> = files.filter((file) => imageTypes.has(file.mediaType)).map((file) => ({ type: 'image', mimeType: file.mediaType, data: readFileSync(file.path).toString('base64') }))
    const others = files.filter((file) => !imageTypes.has(file.mediaType)).map((file) => `[Attached file ${file.filename}: ${file.path} (${file.mediaType}, ${file.size} bytes)]`)
    const prompt = [text, ...others].filter((part) => part !== '').join('\n\n')
    const live = await hostOf(c, row)
    const owner = ownerSessions(c)
    owner.prompted(row.id, text || files[0]?.filename || '')
    rail.changed(owner, row.id)
    const disposition = await piCall(() => live.prompt(prompt, images, behavior, requestId))
    return c.json({ disposition })
  })

  app.post('/api/sessions/:id/bash', async (c) => {
    const row = rowOf(c)
    const { command, excludeFromContext, requestId } = await readJson(c, '{ "command": string, "excludeFromContext"?: boolean, "requestId"?: string }')
    if (requestId !== undefined && (typeof requestId !== 'string' || !submissionIdPattern.test(requestId))) {throw new ApiError(400, 'invalid-body', 'Invalid command requestId.')}
    if (typeof command !== 'string' || command.trim() === '' || command.length > maxPromptLength) {throw new ApiError(400, 'invalid-body', '"command" must be a non-empty string.')}
    if (excludeFromContext !== undefined && typeof excludeFromContext !== 'boolean') {throw new ApiError(400, 'invalid-body', '"excludeFromContext" must be true or false.')}
    const live = await hostOf(c, row)
    const owner = ownerSessions(c)
    owner.prompted(row.id, `!${command}`)
    rail.changed(owner, row.id)
    await piCall(() => live.bash(command, excludeFromContext === true, requestId))
    return c.json({ ok: true }, 202)
  })

  app.post('/api/sessions/:id/abort', async (c) => {
    await liveOf(rowOf(c))?.abort()
    return c.json({ ok: true })
  })

  app.get('/api/sessions/:id/models', async (c) => {
    const live = await hostOf(c, rowOf(c))
    return jsonCached(c.req.raw, await piCall(() => live.models()))
  })

  app.get('/api/sessions/:id/choices', async (c) => {
    const live = await hostOf(c, rowOf(c))
    const [catalog, commands] = await piCall(() => Promise.all([live.models(), live.commands()]))
    return jsonCached(c.req.raw, { models: catalog.models, commands })
  })

  app.get('/api/sessions/:id/stats', async (c) => {
    const live = await hostOf(c, rowOf(c))
    return c.json(await piCall(() => live.stats()))
  })

  app.post('/api/sessions/:id/model', async (c) => {
    const row = rowOf(c)
    const { provider, id, thinking } = await readJson(c, '{ "provider": string, "id": string, "thinking"?: string }')
    if (thinking !== undefined && typeof thinking !== 'string') {throw new ApiError(400, 'invalid-body', '"thinking" must be a string.')}
    if (typeof provider !== 'string' || typeof id !== 'string' || provider === '' || id === '') {throw new ApiError(400, 'invalid-body', 'Send { "provider": string, "id": string }.')}
    const live = await hostOf(c, row)
    return c.json({ state: await piCall(() => live.setModel({ provider, id }, thinking)) })
  })

  app.post('/api/sessions/:id/thinking', async (c) => {
    const row = rowOf(c)
    const { level } = await readJson(c, '{ "level": string }')
    if (typeof level !== 'string' || !/^[a-z]{1,16}$/.test(level)) {throw new ApiError(400, 'invalid-body', 'Send { "level": string }, one of the levels the model offers.')}
    const live = await hostOf(c, row)
    return c.json({ state: await piCall(() => live.setThinkingLevel(level)) })
  })

  app.get('/api/sessions/:id/commands', async (c) => {
    const live = await hostOf(c, rowOf(c))
    return jsonCached(c.req.raw, { commands: await piCall(() => live.commands()) })
  })

  app.post('/api/sessions/:id/compact', async (c) => {
    const row = rowOf(c)
    const { instructions } = await readJson(c, '{ "instructions"?: string }')
    if (instructions !== undefined && (typeof instructions !== 'string' || instructions.length > maxDraftLength)) {throw new ApiError(400, 'invalid-body', '"instructions" must be a string.')}
    const live = await hostOf(c, row)
    live.compact(instructions)
    return c.json({ ok: true }, 202)
  })

  app.get('/api/sessions/:id/fork-points', async (c) => {
    const live = await hostOf(c, rowOf(c))
    return c.json({ messages: await piCall(() => live.forkPoints()) })
  })

  /** `fork` and `clone` move the session's Pi to a new session file, which becomes a new bangent session; the old one stays. */
  async function branch(c: Context<AgentEnv>, how: { fork: string } | 'clone') {
    const row = rowOf(c)
    const live = await hostOf(c, row)
    const result = await piCall(() => live.branch(how))
    if (!result) {throw new ApiError(409, 'pi-refused', 'An extension cancelled it.')}
    const owned = ownerSessions(c)
    const created = owned.create({ cwd: row.cwd, piSessionFile: result.sessionFile, title: `${row.title} (${how === 'clone' ? 'copy' : 'fork'})` })
    if (result.text !== undefined) {owned.saveDraft(created.id, result.text)}
    observe(live, owned, created.id)
    hosts.move(row.id, created.id)
    rail.changed(owned, created.id)
    return c.json({ session: summary(created) }, 201)
  }

  app.post('/api/sessions/:id/fork', async (c) => {
    const { entryId } = await readJson(c, '{ "entryId": string }')
    if (typeof entryId !== 'string' || !requestIdPattern.test(entryId)) {throw new ApiError(400, 'invalid-body', 'Send { "entryId": string } from fork-points.')}
    return branch(c, { fork: entryId })
  })

  app.post('/api/sessions/:id/clone', (c) => branch(c, 'clone'))

  app.post('/api/sessions/:id/ui/:requestId', async (c) => {
    const row = rowOf(c)
    const requestId = c.req.param('requestId')
    if (!requestIdPattern.test(requestId)) {throw new ApiError(400, 'invalid-body', `Dialog ${JSON.stringify(requestId)} is not a dialog id.`)}
    const body = await readJson(c, '{ "value": string } | { "confirmed": boolean } | { "cancelled": true }')
    let answer: UiAnswer
    if (typeof body.value === 'string') {answer = { value: body.value }}
    else if (typeof body.confirmed === 'boolean') {answer = { confirmed: body.confirmed }}
    else if (body.cancelled === true) {answer = { cancelled: true }}
    else {throw new ApiError(400, 'invalid-body', 'Send { "value": string }, { "confirmed": boolean } or { "cancelled": true }.')}
    if (!liveOf(row)?.answer(requestId, answer)) {throw new ApiError(404, 'dialog-not-found', `Session ${row.id} has no open dialog ${requestId}; it was answered already or ran out of time.`)}
    return c.json({ ok: true })
  })

  app.post('/api/sessions/:id/trust', async (c) => {
    const row = rowOf(c)
    const { choice } = await readJson(c, '{ "choice": "trust" | "trust-parent" | "distrust" }')
    if (choice !== 'trust' && choice !== 'trust-parent' && choice !== 'distrust') {throw new ApiError(400, 'invalid-body', '"choice" must be "trust", "trust-parent" or "distrust".')}
    await trust.decide(row.cwd, choice)
    return c.json({ ok: true })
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

  app.delete('/api/sessions/:id', async (c) => {
    const row = rowOf(c)
    await hosts.stop(row.id)
    const owner = ownerSessions(c)
    owner.delete(row.id)
    rail.changed(owner, row.id)
    if (row.piSessionFile?.endsWith('.jsonl')) {rmSync(row.piSessionFile, { force: true })}
    try {
      attachments.removeSession(row.id)
    } catch (error) {
      process.stderr.write(`Removing attachments of deleted session ${row.id} failed: ${Bun.inspect(error)}\n`)
    }
    return c.json({ ok: true })
  })

  app.post('/api/sessions/:id/attachments', async (c) => {
    const row = rowOf(c)
    const maxMultipartBytes = MAX_ATTACHMENT_BYTES + multipartOverhead
    let rawBody: Uint8Array<ArrayBuffer>
    try {
      rawBody = await readBodyWithLimit(c.req.raw, maxMultipartBytes)
    } catch (error) {
      if (error instanceof BodyTooLargeError) {throw tooLarge(Math.max(MAX_ATTACHMENT_BYTES + 1, error.bytes - multipartOverhead))}
      throw new ApiError(400, 'invalid-attachment', 'Body must be multipart/form-data with a "file" field.')
    }
    let file: File | string | null | undefined
    try {
      const form = await new Request(c.req.url, { method: 'POST', headers: c.req.raw.headers, body: rawBody }).formData()
      file = form.get('file')
    } catch {
      throw new ApiError(400, 'invalid-attachment', 'Body must be multipart/form-data with a "file" field.')
    }
    if (file === undefined || file === null || typeof file === 'string') {throw new ApiError(400, 'invalid-attachment', 'Body must be multipart/form-data with a "file" field.')}
    if (file.size > MAX_ATTACHMENT_BYTES) {throw tooLarge(file.size)}
    try {
      const saved = attachments.save({ sessionId: row.id, filename: file.name, mediaType: file.type, size: file.size, data: new Uint8Array(await file.arrayBuffer()) })
      return c.json({ attachment: reference(row.id, saved) }, 201)
    } catch (error) {
      if (error instanceof AttachmentTooLargeError) {throw tooLarge(error.size)}
      if (error instanceof UnknownAttachmentSessionError) {throw new ApiError(404, 'session-not-found', `No session ${row.id}.`)}
      throw error
    }
  })

  /** The chunk's place is the server's: a client that lost count asks here and sends from the answer's `offset`. */
  app.post('/api/sessions/:id/attachments/uploads', async (c) => {
    const row = rowOf(c)
    const { filename, mediaType, size } = await readJson(c, '{ "filename": string, "mediaType": string, "size": number }')
    if (typeof filename !== 'string') {
      throw new ApiError(400, 'invalid-attachment', '"filename" must be a string.')
    }
    if (typeof mediaType !== 'string' || mediaType.length > 255) {throw new ApiError(400, 'invalid-attachment', '"mediaType" must be a string of at most 255 characters.')}
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) {throw new ApiError(400, 'invalid-attachment', '"size" must be a length in bytes.')}
    if (size > MAX_ATTACHMENT_BYTES) {throw tooLarge(size)}
    try {
      const { upload, attachment } = attachments.beginUpload({ sessionId: row.id, filename, mediaType, size })
      return c.json({ upload, ...(attachment && { attachment: reference(row.id, attachment) }) }, 201)
    } catch (error) {
      if (error instanceof AttachmentTooLargeError) {throw tooLarge(error.size)}
      if (error instanceof InvalidUploadError) {throw new ApiError(400, 'invalid-attachment', error.message)}
      if (error instanceof UnknownAttachmentSessionError) {throw new ApiError(404, 'session-not-found', `No session ${row.id}.`)}
      throw error
    }
  })

  app.get('/api/sessions/:id/attachments/uploads/:uploadId', (c) => {
    const row = rowOf(c)
    const upload = attachments.uploadState(row.id, c.req.param('uploadId'))
    if (!upload) {throw new ApiError(404, 'attachment-not-found', `No upload ${c.req.param('uploadId')} in session ${row.id}.`)}
    return c.json({ upload })
  })

  app.patch('/api/sessions/:id/attachments/uploads/:uploadId', async (c) => {
    const row = rowOf(c)
    const uploadId = c.req.param('uploadId')
    const at = c.req.header('upload-offset')
    if (at !== undefined && !/^\d{1,10}$/.test(at)) {throw new ApiError(400, 'invalid-attachment', '"upload-offset" must be the byte a chunk starts at.')}
    let chunk: Uint8Array
    try {
      chunk = await readBodyWithLimit(c.req.raw, maxAttachmentChunkBytes)
    } catch (error) {
      if (error instanceof BodyTooLargeError) {throw chunkTooLarge()}
      throw new ApiError(400, 'invalid-attachment', 'Body must be the next bytes of the file.')
    }
    if (chunk.byteLength === 0) {throw new ApiError(400, 'invalid-attachment', 'Body must be the next bytes of the file.')}
    try {
      const { offset, attachment } = attachments.appendUpload({ sessionId: row.id, uploadId, chunk, ...(at !== undefined && { offset: Number(at) }) })
      return c.json({ offset, ...(attachment && { attachment: reference(row.id, attachment) }) }, attachment ? 201 : 202)
    } catch (error) {
      if (error instanceof UnknownUploadError) {throw new ApiError(404, 'attachment-not-found', error.message)}
      if (error instanceof UnknownAttachmentSessionError) {throw new ApiError(404, 'session-not-found', `No session ${row.id}.`)}
      if (error instanceof UploadOffsetError) {throw new ApiError(409, 'invalid-attachment', error.message)}
      if (error instanceof AttachmentTooLargeError) {throw tooLarge(error.size)}
      if (error instanceof InvalidUploadError) {throw new ApiError(400, 'invalid-attachment', error.message)}
      throw error
    }
  })

  app.delete('/api/sessions/:id/attachments/uploads/:uploadId', (c) => {
    attachments.cancelUpload(rowOf(c).id, c.req.param('uploadId'))
    return c.json({ ok: true })
  })

  app.get('/api/sessions/:id/attachments/:attachmentId', (c) => {
    const row = rowOf(c)
    const attachmentId = c.req.param('attachmentId')
    const stored = attachments.get(row.id, attachmentId)
    if (!stored) {throw new ApiError(404, 'attachment-not-found', `No attachment ${attachmentId} in session ${row.id}.`)}
    return new Response(Bun.file(stored.path), {
      headers: {
        'content-type': stored.mediaType,
        'content-disposition': contentDisposition(stored.filename),
        'x-content-type-options': 'nosniff',
        'content-security-policy': "sandbox; default-src 'none'",
        'cache-control': 'private, max-age=31536000, immutable',
      },
    })
  })

  app.get('/api/sessions/:id/preview', (c) => readPreview(rowOf(c).cwd, c.req.query('path') ?? ''))

  app.post('/api/sessions/:id/files/check', async (c) => {
    const row = rowOf(c)
    const shape = `{ "paths": string[] } with at most ${maxFileChecks} paths`
    const { paths: asked } = await readJson(c, shape, 'invalid-query')
    if (!Array.isArray(asked) || asked.length > maxFileChecks || !asked.every((path) => typeof path === 'string')) {throw new ApiError(400, 'invalid-query', `Body must be JSON: ${shape}.`)}
    return c.json({ files: await previewable(row.cwd, asked) })
  })

  app.get('/api/sessions/:id/files', (c) => {
    const row = rowOf(c)
    try {
      const directory = c.req.query('dir')
      if (directory !== undefined) {return jsonCached(c.req.raw, { entries: listDirectory(row.cwd, directory) })}
      return jsonCached(c.req.raw, { files: listFiles(c.req.query('q') ?? '', { root: row.cwd }) })
    } catch (error) {
      if (error instanceof InvalidFileQueryError) {throw new ApiError(400, 'invalid-query', error.message)}
      throw error
    }
  })

  finishRoutes(app)
  return app
}
