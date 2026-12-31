import { answerReaderHeader, encodeMemoryProject, memoryPageHeader, memoryProjectHeader, richViewsHeader } from '@bangent/protocol'
import type { ImageContent, MemoryChange, UiAnswer } from '@bangent/protocol';
import { contextStorage } from 'hono/context-storage'
import { isAnswerAction, isAnswerEdit, maxPromptLength } from '../pi/current-answer'
import { FirstMemory } from '../pi/first-memory'
import { memoryResponses } from '@bangent/internal/memory-stream'
import { memoryTitle } from './project-memory'
import type { Context } from 'hono';
import { readFileSync } from 'node:fs'
import { ApiError, jsonCached, readJson } from '@bangent/internal/http'
import { deviceZone } from '../follow-ups/extension'
import { requestIdPattern, maxDraftLength, piCall } from './context'
import type { AgentEnv, AgentRoutes, RouteDeps, SessionAccess } from './context'

/** A client's id for one submission, a prompt or a `!` command. */
const submissionIdPattern = /^[a-zA-Z0-9_-]{1,64}$/
const imageTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

function isMemoryChange(value: unknown): value is MemoryChange {
  if (!value || typeof value !== 'object' || !('action' in value)) {return false}
  return value.action === 'clear' ? Object.keys(value).length === 1
    : value.action === 'forget' && 'source' in value && typeof value.source === 'string' && Object.keys(value).length === 2
}

export function commandRoutes(app: AgentRoutes, { pi, attachments, sessions }: RouteDeps, { ownerSessions, summary, rail, rowOf, hostOf, liveOf }: SessionAccess) {
  const { hosts } = pi
  const responses = memoryResponses(pi.memory, title => memoryTitle(title, pi.redact))
  const scope = contextStorage()
  app.post('/api/sessions/:id/memory-check', async c => {
    const row = rowOf(c)
    const page = c.req.header(memoryPageHeader)
    const { check, confirm, change, commit } = await readJson(c, 'Send a memory check or confirmation.')
    const challenge = confirm === undefined ? check : confirm
    if (!page || c.req.raw.signal.aborted || typeof challenge !== 'string' || !submissionIdPattern.test(challenge)) {return c.body(null, 409)}
    if (confirm !== undefined) {
      if (check !== undefined || change !== undefined || (commit !== undefined && typeof commit !== 'string')) {return c.body(null, 409)}
      return c.body(null, responses.check(row.id, page, { confirm: challenge, commit }) ? 204 : 409)
    }
    if (commit !== undefined || (change !== undefined && !isMemoryChange(change))) {return c.body(null, 409)}
    const valid = responses.check(row.id, page, { check: challenge, change })
    return c.body(null, change && !valid ? 409 : 204)
  })

  app.post('/api/sessions/:id/answer', async c => {
    c.header('cache-control', 'private, no-store')
    const row = rowOf(c)
    const language = c.req.header(answerReaderHeader)
    if (!language) {throw new ApiError(403, 'not-owner', 'Confirm the change from a signed-in page.')}
    const action = await readJson(c, 'Confirm one proposed change or undo it.')
    if (!isAnswerAction(action) || !submissionIdPattern.test(action.requestId)) {throw new ApiError(400, 'invalid-body', 'Send one proposal or undo reference and a request id.')}
    const live = await hostOf(c, row)
    return c.json({ currentAnswer: await piCall(() => live.changeAnswer(action, language === 'zh', c.req.header(richViewsHeader) === '1')) })
  })

  app.post('/api/sessions/:id/prompt', (c, next) => c.req.header('accept') === 'text/event-stream' ? scope(c, next) : next(), async (c) => {
    const row = rowOf(c)
    const owner = ownerSessions(c)
    const streaming = c.req.header('accept') === 'text/event-stream'
    const visibility = streaming ? pi.memory?.visibility(owner.userId, row.cwd) : undefined
    const { text = '', attachments: ids = [], behavior, requestId, timeZone, answerEdit, draftBase } = await readJson(c, '{ "text": string, "attachments"?: string[], "behavior"?: "steer" | "followUp" | "answerEdit" }')
    if (draftBase !== undefined && (behavior !== 'answerEdit' || typeof draftBase !== 'string' || !/^[a-f0-9]{64}$/.test(draftBase))) {
      throw new ApiError(400, 'invalid-body', 'Only send a lowercase SHA-256 draft digest with an answer edit.')
    }
    if (requestId !== undefined && (typeof requestId !== 'string' || !submissionIdPattern.test(requestId))) {throw new ApiError(400, 'invalid-body', 'Invalid prompt requestId.')}
    if (typeof text !== 'string' || text.length > maxPromptLength) {throw new ApiError(400, 'invalid-body', `"text" must be a string of at most ${maxPromptLength} characters.`)}
    if (!Array.isArray(ids) || ids.length > 20 || !ids.every((id) => typeof id === 'string')) {throw new ApiError(400, 'invalid-body', '"attachments" must be at most 20 attachment ids.')}
    if (behavior !== undefined && behavior !== 'steer' && behavior !== 'followUp' && behavior !== 'answerEdit') {throw new ApiError(400, 'invalid-body', '"behavior" must be "steer", "followUp" or "answerEdit".')}
    if (answerEdit === undefined && behavior !== 'answerEdit' && text.trim() === '' && ids.length === 0) {throw new ApiError(400, 'invalid-body', 'Send some text or an attachment.')}
    const files = (ids).map((id) => {
      const stored = attachments.get(row.id, id)
      if (!stored) {throw new ApiError(404, 'attachment-not-found', `No attachment ${id} in session ${row.id}.`)}
      return stored
    })
    const images: Array<ImageContent> = files.filter((file) => imageTypes.has(file.mediaType)).map((file) => ({ type: 'image', mimeType: file.mediaType, data: readFileSync(file.path).toString('base64') }))
    const others = files.filter((file) => !imageTypes.has(file.mediaType)).map((file) => `[Attached file ${file.filename}: ${file.path} (${file.mediaType}, ${file.size} bytes)]`)
    const prompt = [text, ...others].filter((part) => part !== '').join('\n\n')
    const live = await hostOf(c, row)
    if (answerEdit !== undefined || behavior === 'answerEdit') {
      if (behavior !== 'answerEdit' || !isAnswerEdit(answerEdit) || !requestId || /^[!/]/.test(text.trimStart())) {
        throw new ApiError(400, 'invalid-body', 'Send draft changes with an ordinary message, a request id and answerEdit mode. Commands cannot carry edits.')
      }
      if (!c.req.header(answerReaderHeader)) {throw new ApiError(403, 'not-owner', 'Submit changes from a signed-in page.')}
      const saved = await piCall(() => live.editAnswer(answerEdit, requestId, text, others, images, ids, c.req.header(richViewsHeader) === '1'))
      if (saved) {
        const matches = draftBase === undefined ? text.trim() && row.draft.trim() === text.trim()
          : new Bun.CryptoHasher('sha256').update(row.draft).digest('hex') === draftBase
        if (row.draft && matches) {owner.clearSentDraft(row.id, row.draft)}
        owner.prompted(row.id, text, deviceZone(timeZone))
        rail.changed(owner, row.id)
      }
      return c.json({ disposition: 'started' })
    }
    // A bare project editor doesn't start a conversation. Leave the empty session out of both history and recent replies.
    const briefOnly = text === '/brief' && !files.length && !row.hasMessages && !row.draft && !row.archived && !row.shared
      && !live.view.messages.length && live.hasProjectBriefCommand
    if (!briefOnly) {
      owner.prompted(row.id, text || files[0]?.filename || '', deviceZone(timeZone))
      rail.changed(owner, row.id)
    }
    const page = c.req.header(memoryPageHeader)
    const project = c.req.header(memoryProjectHeader)
    if (!streaming || !page || !project || project !== encodeMemoryProject(summary(row).project)) {
      const disposition = await piCall(() => live.prompt(prompt, images, behavior, requestId))
      return c.json({ disposition })
    }
    const first = requestId && !row.archived && !row.shared && !visibility?.aborted
      ? new FirstMemory(requestId, row.id, owner.userId, row.cwd) : undefined
    c.set('firstMemory', first)
    const disposition = await piCall(() => live.prompt(prompt, images, behavior, requestId, first))
    return responses.open(row.id, { disposition }, first, sessions.projectBrief(row.id, row.cwd), owner.userId, visibility, c.req.raw.signal, page)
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
}
