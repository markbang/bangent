import {
  type ApiErrorCode,
  createSessionView,
  formatCursor,
  type ImageContent,
  maxAttachmentChunkBytes,
  maxFileChecks,
  parseCursor,
  paths,
  type SessionListEntry,
  type SessionSnapshot,
  type SessionSummary,
  type TrustChoice,
  type UiAnswer,
} from '@bangent/protocol'
import { type Context, Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { AttachmentTooLargeError, type AttachmentStore, InvalidUploadError, MAX_ATTACHMENT_BYTES, UnknownAttachmentSessionError, UnknownUploadError, UploadOffsetError } from './attachments/attachment-store'
import type { AuthService } from './auth/auth'
import { type AuthEnv, clearCookies, clientIp, currentSession, issueCookies, requireOwner } from './auth/http'
import { InvalidFileQueryError, listFiles } from './files/list-files'
import { previewable, readPreview } from './files/preview'
import { healthOf } from './health'
import { AgentFileError } from './pi/agent-dir'
import { type LiveSession, LiveSessionError } from './pi/live-session'
import { ProjectError, ProjectExistsError } from './projects/projects'
import type { PiService } from './service'
import { sessionListStream } from './sessions/list-stream'
import type { OwnerSessions, SessionRow, SessionStore } from './sessions/session-store'
import { SettingsInputError } from './settings/input'

class ApiError extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    readonly code: ApiErrorCode,
    message: string,
  ) {
    super(message)
  }
}

const sessionIdPattern = /^[A-Za-z0-9_-]{1,80}$/
const requestIdPattern = /^[A-Za-z0-9_.:-]{1,128}$/
const maxPromptLength = 200_000
const maxDraftLength = 100_000
const maxTitleLength = 200
/** Room for the multipart boundary and headers around a file at the size limit. */
const multipartOverhead = 64 * 1024
const imageTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const trustChoices: ReadonlySet<string> = new Set<TrustChoice>(['trust', 'trust-parent', 'distrust'])

async function readJson(c: Context<AuthEnv>, shape: string, code: ApiErrorCode = 'invalid-body'): Promise<Record<string, unknown>> {
  let body: unknown
  try {
    body = await c.req.json()
  } catch {
    throw new ApiError(400, code, `Body must be JSON: ${shape}.`)
  }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new ApiError(400, code, `Body must be JSON: ${shape}.`)
  return body as Record<string, unknown>
}

/** Credentials travel in the JSON body only; a query string on a credential route is refused before it is read. */
function assertNoQuery(c: Context<AuthEnv>): void {
  if (new URL(c.req.url).search !== '') throw new ApiError(400, 'credentials-in-url', 'Send credentials in the JSON body; this route takes no query string.')
}

function contentDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_')
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`
}

const tooLarge = (size: number) =>
  new ApiError(413, 'attachment-too-large', `The file is ${(size / (1024 * 1024)).toFixed(1)} MB; the maximum is ${MAX_ATTACHMENT_BYTES / (1024 * 1024)} MB.`)

const chunkTooLarge = () =>
  new ApiError(413, 'attachment-too-large', `A chunk is at most ${(maxAttachmentChunkBytes / (1024 * 1024)).toFixed(1)} MB; send the file in chunks.`)

const userOf = (c: Context<AuthEnv>) => c.get('user').id

const reference = (sessionId: string, attachment: { id: string; filename: string; mediaType: string; size: number }) => ({
  id: attachment.id,
  filename: attachment.filename,
  mediaType: attachment.mediaType,
  size: attachment.size,
  url: paths.attachment(sessionId, attachment.id),
})

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

export type ChatAppOptions = {
  /** The owner account: every route but health, auth state, login and setup requires its session. */
  auth: AuthService
  pi: PiService
  sessions: SessionStore
  attachments: AttachmentStore
  /** Interval of the `: ping` SSE comment that keeps idle proxies and Bun from closing a quiet stream. */
  heartbeatMs?: number
}

export function createChatApp({ auth, pi, sessions, attachments, heartbeatMs = 15_000 }: ChatAppOptions) {
  const app = new Hono<AuthEnv>()
  const { hosts, projects, trust, settings } = pi

  app.use('*', requireOwner(auth, pi.platformAccess))

  app.get(paths.health, (c) => {
    const ok = healthOf(pi.config).healthy
    return c.json({ ok }, ok ? 200 : 503)
  })

  app.get(paths.authState, (c) => c.json({ setupRequired: auth.setupRequired() }))

  app.post(paths.setup, async (c) => {
    assertNoQuery(c)
    const { email, password } = await readJson(c, '{ "email": string, "password": string }', 'invalid-setup')
    const result = await auth.setup({ email, password })
    if (!result.ok) {
      if (result.reason === 'complete') throw new ApiError(409, 'setup-complete', 'This server already has its account. Sign in instead.')
      if (result.reason === 'invalid-email') throw new ApiError(400, 'invalid-setup', 'Enter an email address.')
      throw new ApiError(400, 'invalid-setup', 'Use a password of at least 8 characters.')
    }
    issueCookies(c, result.session)
    return c.json({ user: { email: result.session.user.email } }, 201)
  })

  app.post(paths.login, async (c) => {
    assertNoQuery(c)
    const { email, password } = await readJson(c, '{ "email": string, "password": string }', 'invalid-credentials')
    const previous = currentSession(c)
    const result = await auth.login({ email, password, ip: clientIp(c), ...(previous !== undefined && { previous }) })
    if (!result.ok) {
      if (result.reason === 'limited') throw new ApiError(429, 'rate-limited', 'Too many attempts. Try again later.')
      throw new ApiError(401, 'invalid-credentials', 'The email or password is incorrect.')
    }
    issueCookies(c, result.session)
    return c.json({ user: { email: result.session.user.email } })
  })

  app.post(paths.logout, (c) => {
    const session = currentSession(c)
    if (session !== undefined) auth.logout(session)
    clearCookies(c)
    return c.json({ ok: true })
  })

  app.get(paths.me, (c) => c.json({ user: { email: c.get('user').email } }))

  app.get(paths.config, async (c) => c.json(await settings.config()))

  /** Settings errors are the user's to fix: bad input, or a file of Pi's the server will not rewrite. Neither quotes a key. */
  const settingsChange = async (change: Promise<unknown>) => {
    try {
      return await change
    } catch (error) {
      if (error instanceof SettingsInputError) throw new ApiError(400, 'invalid-settings', error.message)
      if (error instanceof AgentFileError) throw new ApiError(409, 'invalid-settings-file', error.message)
      throw error
    }
  }

  app.get(paths.settings, async (c) => c.json(await settings.view()))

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
    const body = await readJson(c, '{ "provider": string, "model": string }', 'invalid-settings')
    return c.json(await settingsChange(settings.setModel(body)))
  })

  app.put(paths.settingsModelOverrides, async (c) => {
    const body = await readJson(c, '{ "modelOverrides": object }', 'invalid-settings')
    return c.json(await settingsChange(settings.setModelOverrides(body)))
  })

  app.get(paths.projects, (c) => c.json({ root: projects.root, projects: projects.list() }))

  app.post(paths.projects, async (c) => {
    const { name } = await readJson(c, '{ "name": string }', 'invalid-project')
    if (typeof name !== 'string') throw new ApiError(400, 'invalid-project', '"name" must be a project directory name.')
    try {
      return c.json({ project: projects.create(name) }, 201)
    } catch (error) {
      if (error instanceof ProjectExistsError) throw new ApiError(409, 'project-exists', error.message)
      if (error instanceof ProjectError) throw new ApiError(400, 'invalid-project', error.message)
      throw error
    }
  })

  const ownerSessions = (c: Context<AuthEnv>): OwnerSessions => sessions.forOwner(userOf(c))

  const summary = (row: SessionRow): SessionSummary => ({ id: row.id, title: row.title, project: projects.idOf(row.cwd) })

  const listEntry = (row: SessionRow): SessionListEntry => ({ ...summary(row), hasMessages: row.hasMessages, running: hosts.get(row.id)?.active ?? false, updatedAt: row.updatedAt })
  const rail = sessionListStream(listEntry, heartbeatMs)
  const observe = (live: LiveSession, owner: OwnerSessions, id: string) => { live.onActivityChange = () => rail.changed(owner, id) }

  function rowOf(c: Context<AuthEnv>): SessionRow {
    const id = c.req.param('id') ?? ''
    if (!sessionIdPattern.test(id)) throw new ApiError(400, 'invalid-session-id', `Session id ${JSON.stringify(id)} must match ${sessionIdPattern.source}.`)
    const row = ownerSessions(c).get(id)
    if (!row) throw new ApiError(404, 'session-not-found', `No session ${id}.`)
    return row
  }

  const specOf = (row: SessionRow) => ({ cwd: row.cwd, ...(row.piSessionFile && { sessionFile: row.piSessionFile }) })

  /** The session's Pi, started if needed; the session keeps the file Pi named, so the next Pi resumes it. */
  async function ensure(c: Context<AuthEnv>, row: SessionRow): Promise<LiveSession> {
    const live = await hosts.ensure(row.id, specOf(row))
    observe(live, ownerSessions(c), row.id)
    if (live.sessionFile && live.sessionFile !== row.piSessionFile) sessions.setPiSessionFile(row.id, live.sessionFile)
    return live
  }

  /** `ensure`, after asking about trust: a project with trust-gated files and no decision is asked about first. */
  async function hostOf(c: Context<AuthEnv>, row: SessionRow): Promise<LiveSession> {
    if (!hosts.get(row.id) && (await trust.question(row.cwd))) throw new ApiError(409, 'trust-required', `Decide whether Pi may load the project files of ${row.cwd} first.`)
    try {
      return await ensure(c, row)
    } catch (error) {
      throw new ApiError(503, 'pi-unavailable', message(error))
    }
  }

  /** The session's Pi only if it is up: answering a dialog or stopping never starts one. */
  const liveOf = (row: SessionRow) => hosts.get(row.id)

  /** Pi refused what was asked, or is busy; its own words go back. */
  async function piCall<T>(call: () => T | Promise<T>): Promise<T> {
    try {
      return await call()
    } catch (error) {
      if (error instanceof LiveSessionError) throw new ApiError(409, 'pi-refused', error.message)
      throw error
    }
  }

  app.get(paths.sessions, (c) => {
    const owner = ownerSessions(c)
    return c.req.header('accept') === 'text/event-stream' ? rail.open(c, owner) : c.json({ sessions: owner.list().map(listEntry) })
  })

  app.post(paths.sessions, async (c) => {
    const raw = await c.req.text()
    let project: unknown
    if (raw.trim() !== '') {
      try {
        project = (JSON.parse(raw) as { project?: unknown } | null)?.project
      } catch {
        throw new ApiError(400, 'invalid-body', 'Body must be empty or JSON: { "project"?: string }.')
      }
    }
    if (project !== undefined && typeof project !== 'string') throw new ApiError(400, 'invalid-project', '"project" must be a project id from /api/projects.')
    let path: string
    try {
      path = projects.resolve(project).path
    } catch (error) {
      if (error instanceof ProjectError) throw new ApiError(400, 'invalid-project', error.message)
      throw error
    }
    const owner = ownerSessions(c)
    const row = owner.create({ cwd: path })
    rail.changed(owner, row.id)
    return c.json({ session: summary(row) }, 201)
  })

  app.get('/api/sessions/:id', async (c) => {
    const row = rowOf(c)
    const base = { session: { ...summary(row), cwd: row.cwd }, draft: row.draft }
    const question = hosts.get(row.id) ? undefined : await trust.question(row.cwd)
    if (question) return c.json({ ...base, view: createSessionView(), cursor: null, trust: question } satisfies SessionSnapshot)
    try {
      const live = await ensure(c, row)
      return c.json({ ...base, view: live.view, cursor: live.cursor } satisfies SessionSnapshot)
    } catch (error) {
      return c.json({ ...base, view: createSessionView({ host: { status: 'exited', error: message(error) } }), cursor: null } satisfies SessionSnapshot)
    }
  })

  app.get('/api/sessions/:id/events', (c) => {
    const row = rowOf(c)
    const raw = c.req.header('last-event-id') ?? c.req.query('cursor')
    const cursor = raw === undefined || raw === '' ? undefined : parseCursor(raw)
    if (raw !== undefined && raw !== '' && !cursor) throw new ApiError(400, 'invalid-cursor', `Cursor ${JSON.stringify(raw)} must be "<epoch>:<seq>".`)
    const live = hosts.get(row.id)
    const response = streamSSE(c, async (sse) => {
      const reset = () => sse.writeSSE({ data: JSON.stringify({ type: 'bangent_reset' }) })
      const backlog = live && cursor && cursor.epoch === live.epoch ? live.since(cursor.seq) : 'reset'
      if (backlog === 'reset' || !live) return void (await reset())
      const queue = [...backlog]
      let wake: (() => void) | undefined
      let open = true
      const unsubscribe = live.subscribe((entry) => {
        queue.push(entry)
        wake?.()
      })
      sse.onAbort(() => {
        open = false
        wake?.()
      })
      const heartbeat = setInterval(() => {
        if (open) void sse.write(': ping\n\n')
      }, heartbeatMs)
      try {
        while (open) {
          const entry = queue.shift()
          if (!entry) {
            await new Promise<void>((resolve) => (wake = resolve))
            wake = undefined
            continue
          }
          await sse.writeSSE({ id: formatCursor({ epoch: live.epoch, seq: entry.seq }), data: JSON.stringify(entry.record) })
          if (entry.record.type === 'bangent_moved') break
          if (entry.record.type === 'bangent_host' && entry.record.status === 'exited') {
            await reset()
            break
          }
        }
      } finally {
        unsubscribe()
        clearInterval(heartbeat)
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
    if (requestId !== undefined && (typeof requestId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(requestId))) throw new ApiError(400, 'invalid-body', 'Invalid prompt requestId.')
    if (typeof text !== 'string' || text.length > maxPromptLength) throw new ApiError(400, 'invalid-body', `"text" must be a string of at most ${maxPromptLength} characters.`)
    if (!Array.isArray(ids) || ids.length > 20 || !ids.every((id) => typeof id === 'string')) throw new ApiError(400, 'invalid-body', '"attachments" must be at most 20 attachment ids.')
    if (behavior !== undefined && behavior !== 'steer' && behavior !== 'followUp') throw new ApiError(400, 'invalid-body', '"behavior" must be "steer" or "followUp".')
    if (text.trim() === '' && ids.length === 0) throw new ApiError(400, 'invalid-body', 'Send some text or an attachment.')
    const files = (ids as string[]).map((id) => {
      const stored = attachments.get(row.id, id)
      if (!stored) throw new ApiError(404, 'attachment-not-found', `No attachment ${id} in session ${row.id}.`)
      return stored
    })
    const images: ImageContent[] = files.filter((file) => imageTypes.has(file.mediaType)).map((file) => ({ type: 'image', mimeType: file.mediaType, data: readFileSync(file.path).toString('base64') }))
    const others = files.filter((file) => !imageTypes.has(file.mediaType)).map((file) => `[Attached file ${file.filename}: ${file.path} (${file.mediaType}, ${file.size} bytes)]`)
    const prompt = [text, ...others].filter((part) => part !== '').join('\n\n')
    const live = await hostOf(c, row)
    const owner = ownerSessions(c)
    owner.prompted(row.id, text || files[0]?.filename || '')
    rail.changed(owner, row.id)
    const disposition = await piCall(() => live.prompt(prompt, images, behavior as 'steer' | 'followUp' | undefined, requestId))
    return c.json({ disposition })
  })

  app.post('/api/sessions/:id/bash', async (c) => {
    const row = rowOf(c)
    const { command, excludeFromContext } = await readJson(c, '{ "command": string, "excludeFromContext"?: boolean }')
    if (typeof command !== 'string' || command.trim() === '' || command.length > maxPromptLength) throw new ApiError(400, 'invalid-body', '"command" must be a non-empty string.')
    if (excludeFromContext !== undefined && typeof excludeFromContext !== 'boolean') throw new ApiError(400, 'invalid-body', '"excludeFromContext" must be true or false.')
    const live = await hostOf(c, row)
    const owner = ownerSessions(c)
    owner.prompted(row.id, `!${command}`)
    rail.changed(owner, row.id)
    await piCall(() => live.bash(command, excludeFromContext === true))
    return c.json({ ok: true }, 202)
  })

  app.post('/api/sessions/:id/abort', async (c) => {
    await liveOf(rowOf(c))?.abort()
    return c.json({ ok: true })
  })

  app.get('/api/sessions/:id/models', async (c) => {
    const live = await hostOf(c, rowOf(c))
    return c.json(await piCall(() => live.models()))
  })

  app.post('/api/sessions/:id/model', async (c) => {
    const row = rowOf(c)
    const { provider, id } = await readJson(c, '{ "provider": string, "id": string }')
    if (typeof provider !== 'string' || typeof id !== 'string' || provider === '' || id === '') throw new ApiError(400, 'invalid-body', 'Send { "provider": string, "id": string }.')
    const live = await hostOf(c, row)
    return c.json({ state: await piCall(() => live.setModel({ provider, id })) })
  })

  app.post('/api/sessions/:id/thinking', async (c) => {
    const row = rowOf(c)
    const { level } = await readJson(c, '{ "level": string }')
    if (typeof level !== 'string' || !/^[a-z]{1,16}$/.test(level)) throw new ApiError(400, 'invalid-body', 'Send { "level": string }, one of the levels the model offers.')
    const live = await hostOf(c, row)
    return c.json({ state: await piCall(() => live.setThinkingLevel(level)) })
  })

  app.get('/api/sessions/:id/commands', async (c) => {
    const live = await hostOf(c, rowOf(c))
    return c.json({ commands: await piCall(() => live.commands()) })
  })

  app.post('/api/sessions/:id/compact', async (c) => {
    const row = rowOf(c)
    const { instructions } = await readJson(c, '{ "instructions"?: string }')
    if (instructions !== undefined && (typeof instructions !== 'string' || instructions.length > maxDraftLength)) throw new ApiError(400, 'invalid-body', '"instructions" must be a string.')
    const live = await hostOf(c, row)
    live.compact(instructions as string | undefined)
    return c.json({ ok: true }, 202)
  })

  app.get('/api/sessions/:id/fork-points', async (c) => {
    const live = await hostOf(c, rowOf(c))
    return c.json({ messages: await piCall(() => live.forkPoints()) })
  })

  /** `fork` and `clone` move the session's Pi to a new session file, which becomes a new bangent session; the old one stays. */
  async function branch(c: Context<AuthEnv>, how: { fork: string } | 'clone') {
    const row = rowOf(c)
    const live = await hostOf(c, row)
    const result = await piCall(() => live.branch(how))
    if (!result) throw new ApiError(409, 'pi-refused', 'An extension cancelled it.')
    const owned = ownerSessions(c)
    const created = owned.create({ cwd: row.cwd, piSessionFile: result.sessionFile, title: `${row.title} (${how === 'clone' ? 'copy' : 'fork'})` })
    if (result.text !== undefined) owned.saveDraft(created.id, result.text)
    observe(live, owned, created.id)
    hosts.move(row.id, created.id)
    rail.changed(owned, created.id)
    return c.json({ session: summary(created) }, 201)
  }

  app.post('/api/sessions/:id/fork', async (c) => {
    const { entryId } = await readJson(c, '{ "entryId": string }')
    if (typeof entryId !== 'string' || !requestIdPattern.test(entryId)) throw new ApiError(400, 'invalid-body', 'Send { "entryId": string } from fork-points.')
    return branch(c, { fork: entryId })
  })

  app.post('/api/sessions/:id/clone', (c) => branch(c, 'clone'))

  app.post('/api/sessions/:id/ui/:requestId', async (c) => {
    const row = rowOf(c)
    const requestId = c.req.param('requestId')
    if (!requestIdPattern.test(requestId)) throw new ApiError(400, 'invalid-body', `Dialog ${JSON.stringify(requestId)} is not a dialog id.`)
    const body = await readJson(c, '{ "value": string } | { "confirmed": boolean } | { "cancelled": true }')
    let answer: UiAnswer
    if (typeof body.value === 'string') answer = { value: body.value }
    else if (typeof body.confirmed === 'boolean') answer = { confirmed: body.confirmed }
    else if (body.cancelled === true) answer = { cancelled: true }
    else throw new ApiError(400, 'invalid-body', 'Send { "value": string }, { "confirmed": boolean } or { "cancelled": true }.')
    if (!liveOf(row)?.answer(requestId, answer)) throw new ApiError(404, 'dialog-not-found', `Session ${row.id} has no open dialog ${requestId}; it was answered already or ran out of time.`)
    return c.json({ ok: true })
  })

  app.post('/api/sessions/:id/trust', async (c) => {
    const row = rowOf(c)
    const { choice } = await readJson(c, '{ "choice": "trust" | "trust-parent" | "distrust" }')
    if (typeof choice !== 'string' || !trustChoices.has(choice)) throw new ApiError(400, 'invalid-body', '"choice" must be "trust", "trust-parent" or "distrust".')
    await trust.decide(row.cwd, choice as TrustChoice)
    return c.json({ ok: true })
  })

  app.put('/api/sessions/:id/draft', async (c) => {
    const row = rowOf(c)
    const { draft } = await readJson(c, '{ "draft": string }', 'invalid-draft')
    if (typeof draft !== 'string' || draft.length > maxDraftLength) throw new ApiError(400, 'invalid-draft', `"draft" must be a string of at most ${maxDraftLength} characters.`)
    ownerSessions(c).saveDraft(row.id, draft)
    return c.json({ ok: true })
  })

  app.patch('/api/sessions/:id', async (c) => {
    let row = rowOf(c)
    const { title, project } = await readJson(c, '{ "title"?: string, "project"?: string }', 'invalid-body')
    if (title === undefined && project === undefined) {
      throw new ApiError(400, 'invalid-body', 'Send "title" and/or "project".')
    }
    if (title !== undefined && (typeof title !== 'string' || title.length > maxTitleLength)) {
      throw new ApiError(400, 'invalid-title', `"title" must be a string of at most ${maxTitleLength} characters; send "" to use the automatic title.`)
    }
    if (project !== undefined) {
      if (typeof project !== 'string') throw new ApiError(400, 'invalid-project', '"project" must be a project id from /api/projects.')
      let path: string
      try {
        path = projects.resolve(project).path
      } catch (error) {
        if (error instanceof ProjectError) throw new ApiError(400, 'invalid-project', error.message)
        throw error
      }
      if (path !== row.cwd) {
        if (row.hasMessages) {
          throw new ApiError(409, 'pi-refused', 'Cannot change the project of a session that has already started.')
        }
        await hosts.stop(row.id)
        if (row.piSessionFile?.endsWith('.jsonl')) rmSync(row.piSessionFile, { force: true })
        const moved = ownerSessions(c).setCwd(row.id, path)
        if (!moved) throw new ApiError(409, 'pi-refused', 'Cannot change the project of a session that has already started.')
        row = moved
      }
    }
    if (title !== undefined) {
      row = ownerSessions(c).rename(row.id, title)!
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
    if (row.piSessionFile?.endsWith('.jsonl')) rmSync(row.piSessionFile, { force: true })
    try {
      attachments.removeSession(row.id)
    } catch (error) {
      console.error(`Removing attachments of deleted session ${row.id} failed`, error)
    }
    return c.json({ ok: true })
  })

  app.post('/api/sessions/:id/attachments', async (c) => {
    const row = rowOf(c)
    const declared = Number(c.req.header('content-length') ?? 0)
    if (declared > MAX_ATTACHMENT_BYTES + multipartOverhead) throw tooLarge(declared - multipartOverhead)
    let file: unknown
    try {
      file = (await c.req.parseBody())['file']
    } catch {
      throw new ApiError(400, 'invalid-attachment', 'Body must be multipart/form-data with a "file" field.')
    }
    if (!(file instanceof File)) throw new ApiError(400, 'invalid-attachment', 'Body must be multipart/form-data with a "file" field.')
    if (file.size > MAX_ATTACHMENT_BYTES) throw tooLarge(file.size)
    try {
      const saved = attachments.save({ sessionId: row.id, filename: file.name, mediaType: file.type, size: file.size, data: new Uint8Array(await file.arrayBuffer()) })
      return c.json({ attachment: reference(row.id, saved) }, 201)
    } catch (error) {
      if (error instanceof AttachmentTooLargeError) throw tooLarge(error.size)
      if (error instanceof UnknownAttachmentSessionError) throw new ApiError(404, 'session-not-found', `No session ${row.id}.`)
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
    if (typeof mediaType !== 'string' || mediaType.length > 255) throw new ApiError(400, 'invalid-attachment', '"mediaType" must be a string of at most 255 characters.')
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) throw new ApiError(400, 'invalid-attachment', '"size" must be a length in bytes.')
    if (size > MAX_ATTACHMENT_BYTES) throw tooLarge(size)
    try {
      const { upload, attachment } = attachments.beginUpload({ sessionId: row.id, filename, mediaType, size })
      return c.json({ upload, ...(attachment && { attachment: reference(row.id, attachment) }) }, 201)
    } catch (error) {
      if (error instanceof AttachmentTooLargeError) throw tooLarge(error.size)
      if (error instanceof InvalidUploadError) throw new ApiError(400, 'invalid-attachment', error.message)
      if (error instanceof UnknownAttachmentSessionError) throw new ApiError(404, 'session-not-found', `No session ${row.id}.`)
      throw error
    }
  })

  app.get('/api/sessions/:id/attachments/uploads/:uploadId', (c) => {
    const row = rowOf(c)
    const upload = attachments.uploadState(row.id, c.req.param('uploadId'))
    if (!upload) throw new ApiError(404, 'attachment-not-found', `No upload ${c.req.param('uploadId')} in session ${row.id}.`)
    return c.json({ upload })
  })

  app.patch('/api/sessions/:id/attachments/uploads/:uploadId', async (c) => {
    const row = rowOf(c)
    const uploadId = c.req.param('uploadId')
    const declared = Number(c.req.header('content-length') ?? 0)
    if (declared > maxAttachmentChunkBytes) throw chunkTooLarge()
    const at = c.req.header('upload-offset')
    if (at !== undefined && !/^\d{1,10}$/.test(at)) throw new ApiError(400, 'invalid-attachment', '"upload-offset" must be the byte a chunk starts at.')
    let chunk: Uint8Array
    try {
      chunk = new Uint8Array(await c.req.arrayBuffer())
    } catch {
      throw new ApiError(400, 'invalid-attachment', 'Body must be the next bytes of the file.')
    }
    if (chunk.byteLength === 0) throw new ApiError(400, 'invalid-attachment', 'Body must be the next bytes of the file.')
    if (chunk.byteLength > maxAttachmentChunkBytes) throw chunkTooLarge()
    try {
      const { offset, attachment } = attachments.appendUpload({ sessionId: row.id, uploadId, chunk, ...(at !== undefined && { offset: Number(at) }) })
      return c.json({ offset, ...(attachment && { attachment: reference(row.id, attachment) }) }, attachment ? 201 : 202)
    } catch (error) {
      if (error instanceof UnknownUploadError) throw new ApiError(404, 'attachment-not-found', error.message)
      if (error instanceof UnknownAttachmentSessionError) throw new ApiError(404, 'session-not-found', `No session ${row.id}.`)
      if (error instanceof UploadOffsetError) throw new ApiError(409, 'invalid-attachment', error.message)
      if (error instanceof AttachmentTooLargeError) throw tooLarge(error.size)
      if (error instanceof InvalidUploadError) throw new ApiError(400, 'invalid-attachment', error.message)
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
    if (!stored) throw new ApiError(404, 'attachment-not-found', `No attachment ${attachmentId} in session ${row.id}.`)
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

  /** Pi's credentials stay out of the viewer even in the platform project, where they are ordinary files. */
  const previewOptions = { secrets: [join(pi.agentDir, 'models.json'), join(pi.agentDir, 'auth.json')] }

  app.get('/api/sessions/:id/preview', (c) => readPreview(rowOf(c).cwd, c.req.query('path') ?? '', previewOptions))

  app.post('/api/sessions/:id/files/check', async (c) => {
    const row = rowOf(c)
    const shape = `{ "paths": string[] } with at most ${maxFileChecks} paths`
    const { paths: asked } = await readJson(c, shape, 'invalid-query')
    if (!Array.isArray(asked) || asked.length > maxFileChecks || !asked.every((path) => typeof path === 'string')) throw new ApiError(400, 'invalid-query', `Body must be JSON: ${shape}.`)
    return c.json({ files: await previewable(row.cwd, asked, previewOptions) })
  })

  app.get('/api/sessions/:id/files', (c) => {
    const row = rowOf(c)
    try {
      return c.json({ files: listFiles(c.req.query('q') ?? '', { root: row.cwd }) })
    } catch (error) {
      if (error instanceof InvalidFileQueryError) throw new ApiError(400, 'invalid-query', error.message)
      throw error
    }
  })

  app.notFound((c) => c.json({ error: { code: 'not-found', message: `No route for ${c.req.method} ${c.req.path}.` } }, 404))

  app.onError((error, c) => {
    if (error instanceof ApiError) return c.json({ error: { code: error.code, message: error.message } }, error.status)
    console.error(error)
    return c.json({ error: { code: 'internal', message: 'Internal server error.' } }, 500)
  })

  return app
}
