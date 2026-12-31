import { answerReaderHeader, createSessionView, foldedTranscript, formatCursor, parseCursor, parseViewProgram, richViewsHeader } from '@bangent/protocol';
import type { AgentMessage, CurrentAnswer, SessionHistory, SessionHistoryAfter, SessionRecord, SessionSnapshot, SessionView, TraceHistory, TraceHistoryAfter, TraceSnapshot, ViewCapability } from '@bangent/protocol';
import { streamSSE } from 'hono/streaming'
import type { Context } from 'hono'
import { emptyAnswer, readableRecord, readableReply, readableStreaming } from '../sessions/readable-reply'
import type { ReplyNotice } from '../sessions/readable-reply'
import { foldedPage } from '../sessions/folded-page'
import { compactPage, lightRecord, pageBytes, pageEnd, pageStart, snapshotStart, summaryPage, summaryPageAfter, summaryView, traceDetails } from '../sessions/transcript-page'
import { createTranscriptSearch, parseSearch, searchBodyBytes } from '../sessions/transcript-search'
import { ApiError, readJson } from '@bangent/internal/http'
import { listNoticeFor } from '../pi/printed-program'
import { message } from './context'
import type { AgentRoutes, RouteDeps, SessionAccess } from './context'

/** The cursor of the page before one that starts at Pi message `start`; `null` when that page is the first. */
const beforeCursor = (epoch: string, start: number) => (start > 0 ? formatCursor({ epoch, seq: start }) : null)

const staleTranscript = () => new ApiError(409, 'stale-cursor', 'The transcript changed; load its snapshot again.')

type Views = false | ViewCapability

function projectAnswer(answer: CurrentAnswer | undefined | null, views: Views) {
  if (views && answer && parseViewProgram(answer.program, views)) {return answer}
}

// A scalar proposal can belong to a rich program, even when the original is on another page.
function supportsProposal(session: SessionView, id: string, views: ViewCapability) {
  if (session.currentAnswer?.id === id) {return !!projectAnswer(session.currentAnswer, views)}
  const origin = session.messages.find(item => item.role === 'assistant' && item.bangentView?.id === id)
  return origin?.role === 'assistant' && origin.bangentView?.version === 2 && !!parseViewProgram(origin.bangentView.program, views)
}

function projectView(message: AgentMessage, session: SessionView, views: Views, notice: ReplyNotice, ensureText = false): AgentMessage {
  if (message.role !== 'assistant') {return message}
  const enhanced = views === 'collections' || views === 'rich'
  const { bangentView: view, bangentProposal: proposal, interactiveUnavailable, originalReplyId, ...plain } = message
  if (originalReplyId) {
    return { ...plain, content: [{ type: 'text', text: notice(message) }], ...(enhanced && { originalReplyId }) }
  }
  if (emptyAnswer(message)) {return ensureText ? readableReply(plain, notice(message)) : plain}
  if (!view && !proposal && !interactiveUnavailable) {return message}
  if (views && message.stopReason === 'stop' && message.content.some(part => part.type === 'text' && part.text.trim()) && !message.content.some(part => part.type === 'toolCall')) {
    if (view?.version === 2) {
      const parsed = parseViewProgram(view.program, 'rich')
      if (parsed?.capability === 'rich' && views !== 'rich') {return { ...plain, interactiveReply: false }}
      const collection = parsed?.fields.some(field => field.kind === 'Collection')
      if (parsed && (!collection || (enhanced && typeof view.id === 'string' && view.id))) {
        return { ...plain, interactiveReply: false, bangentView: { version: 2, program: view.program, ...(typeof view.id === 'string' && { id: view.id }) } }
      }
    }
    if (proposal && supportsProposal(session, proposal.id, views)) {return { ...plain, interactiveReply: false, bangentProposal: proposal }}
  }
  const failed = enhanced && (interactiveUnavailable || view?.version === 2)
  return { ...plain, interactiveReply: false, ...(failed && { interactiveUnavailable: true }) }
}

function projectRecord(record: SessionRecord, session: SessionView, views: Views, notice: ReplyNotice, ensureText: boolean): SessionRecord {
  switch (record.type) {
    case 'bangent_answer': return { type: record.type, currentAnswer: projectAnswer(record.currentAnswer, views) ?? null }
    case 'message_end': return { ...record, message: projectView(record.message, session, views, notice, ensureText) }
    case 'message_start':
    case 'turn_end': return { ...record, message: projectView(record.message, session, views, notice) }
    case 'agent_end':
    case 'bangent_messages': return { ...record, messages: record.messages.map(message => projectView(message, session, views, notice)) }
    default: return record
  }
}

function compactTools(tools: SessionView['tools'], page: Array<AgentMessage>, folded: boolean) {
  if (!Object.keys(tools).length) {return tools}
  const saved = new Set<string>()
  const visible = new Set<string>()
  for (const entry of page) {
    if (entry.role === 'toolResult') {saved.add(entry.toolCallId)}
    if (folded && entry.role === 'assistant') {
      for (const part of entry.content) {if (part.type === 'toolCall') {visible.add(part.id)}}
    }
  }
  // Unsaved live results must survive a reconnect. Saved results load from their own disclosure.
  return Object.fromEntries(Object.entries(tools)
    .filter(([id, run]) => !folded || visible.has(id) || run.running)
    .map(([id, run]) => [id, saved.has(id) ? {
      toolCallId: run.toolCallId, toolName: run.toolName, args: undefined, running: run.running, durationMs: run.durationMs,
    } : run]))
}

function presentation(c: Context) {
  c.header('cache-control', 'private, no-store')
  const params = new URL(c.req.url).searchParams
  const summary = params.getAll('trace').includes('summary')
  const modes = params.getAll('compact')
  const compact = modes.includes('1')
  const flags = params.getAll('openui')
  const capable = c.req.method === 'GET' && compact && modes.length === 1 && flags.length === 1 && (flags[0] === '1' || flags[0] === '2')
  const collections = params.getAll('collections')
  const enhanced = c.req.header(richViewsHeader) === '1' ? 'rich' : 'collections'
  const views: Views = !summary && capable && flags[0] === '2' && !!c.req.header(answerReaderHeader) &&
    (collections.length === 1 && collections[0] === '1' ? enhanced : 'scalar')
  const chinese = c.req.header('accept-language') === 'zh'
  const notice: ReplyNotice = message => {
    if (message?.originalReplyId) {return listNoticeFor(chinese)}
    if (message?.interactiveReply === false && !message.interactiveUnavailable && !message.bangentView) {
      return chinese ? '未收到可读的回答，请重试。' : 'No readable answer. Please try again.'
    }
    return views === 'collections' || views === 'rich'
      ? (chinese ? '填写区不可用，可以直接回复文字。' : 'The editor is unavailable. You can reply in text.')
      : (chinese ? '这条交互回复无法显示，请重试。' : 'This interactive reply cannot be displayed. Please try again.')
  }
  const plain = summary || (compact && !capable)
  function readPage(session: SessionView, start: number, end: number) {
    const { messages } = session
    const page = compact ? compactPage(messages, start, end, plain ? notice() : undefined) : messages.slice(start, end)
    return page.map(message => projectView(message, session, views, notice, compact))
  }
  const folded = capable && !summary && c.req.header('accept') === foldedTranscript
  return { summary, compact, notice, plain, views, readPage, folded } as const
}

export function transcriptRoutes(app: AgentRoutes, { pi, heartbeatMs, sseQueueLimit }: RouteDeps, { summary, rowOf, ensure, hostOf, liveOf }: SessionAccess) {
  const { hosts, trust } = pi
  const search = createTranscriptSearch()

  app.get('/api/sessions/:id', async (c) => {
    const row = rowOf(c)
    const { summary: light, compact, plain, notice, readPage, views, folded } = presentation(c)
    const base = { session: { ...summary(row), cwd: row.cwd }, draft: row.draft }
    const empty = { ...base, view: createSessionView(), cursor: null, history: { before: null } }
    const question = hosts.get(row.id) ? undefined : await trust.question(row.cwd)
    if (question) {return c.json({ ...empty, trust: question } satisfies SessionSnapshot)}
    try {
      const live = await ensure(c, row)
      const { messages, tools } = live.view
      const resultId = rowOf(c).result?.id
      if (light) {
        const page = summaryPage(messages, messages.length, notice)
        return c.json({
          ...base,
          view: { ...summaryView(live.view), resultId, messages: page.messages },
          cursor: live.cursor,
          history: { before: beforeCursor(live.transcriptEpoch, page.start) },
          traceEpoch: live.transcriptEpoch,
        } satisfies TraceSnapshot)
      }
      const outer = folded ? foldedPage({ view: live.view, epoch: live.epoch, traceEpoch: live.transcriptEpoch, readPage }, 'snapshot', messages.length) : undefined
      const start = outer?.start ?? snapshotStart(messages, compact)
      const page = outer?.messages ?? readPage(live.view, start, messages.length)
      return c.json({
        ...base,
        view: {
          ...live.view,
          currentAnswer: projectAnswer(live.view.currentAnswer, views),
          streaming: plain ? readableStreaming(live.view) : live.view.streaming,
          resultId,
          messages: page,
          tools: compact ? compactTools(tools, page, folded) : tools,
        },
        cursor: live.cursor,
        history: { before: beforeCursor(live.epoch, start) },
        traceEpoch: live.transcriptEpoch,
      } satisfies SessionSnapshot)
    } catch (error) {
      return c.json({ ...empty, view: createSessionView({ host: { status: 'exited', error: message(error) } }) } satisfies SessionSnapshot)
    }
  })

  app.post('/api/sessions/:id/original-reply', async c => {
    c.header('cache-control', 'private, no-store')
    if (!c.req.header(answerReaderHeader)) {throw new ApiError(403, 'not-owner', 'Open the original from a signed-in page.')}
    const { originalReplyId } = await readJson(c, '{ "originalReplyId": string }')
    if (typeof originalReplyId !== 'string' || !/^[a-f0-9-]{36}$/.test(originalReplyId)) {throw new ApiError(400, 'invalid-body', 'Send an original reply id.')}
    const text = (await hostOf(c, rowOf(c))).originalReply(originalReplyId)
    if (text === undefined) {throw new ApiError(404, 'not-found', 'No original for this reply in the current session.')}
    return c.json({ text })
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
    const rawAfter = c.req.query('after')
    const raw = rawAfter ?? c.req.query('before')
    const cursor = raw === undefined ? undefined : parseCursor(raw)
    if (!cursor) {throw new ApiError(400, 'invalid-cursor', 'Send ?before= with the `history.before` cursor of the page to load the one before it, or ?after= with a cursor to load the page from it.')}
    const traceEpoch = c.req.query('traceEpoch')
    const live = traceEpoch === undefined ? await ensure(c, row) : liveOf(row)
    if (!live || (traceEpoch !== undefined && traceEpoch !== live.transcriptEpoch)) {throw staleTranscript()}
    const { messages } = live.view
    const { summary, compact, notice, readPage, folded } = presentation(c)
    if (folded) {
      if (cursor.epoch !== live.epoch || cursor.seq > messages.length) {throw staleTranscript()}
      const source = { view: live.view, epoch: live.epoch, traceEpoch: live.transcriptEpoch, readPage }
      const page = foldedPage(source, rawAfter === undefined ? 'before' : 'after', cursor.seq)
      if (rawAfter === undefined) {return c.json({ messages: page.messages, before: beforeCursor(live.epoch, page.start) } satisfies SessionHistory)}
      const after = page.end < messages.length ? formatCursor({ epoch: live.epoch, seq: page.end }) : null
      return c.json({ messages: page.messages, start: page.start, after } satisfies SessionHistoryAfter)
    }
    if (rawAfter !== undefined) {
      if (summary) {
        if (cursor.epoch !== live.transcriptEpoch || cursor.seq > messages.length) {throw staleTranscript()}
        const page = summaryPageAfter(messages, cursor.seq, notice)
        const after = page.end < messages.length ? formatCursor({ epoch: live.transcriptEpoch, seq: page.end }) : null
        return c.json({ messages: page.messages, after } satisfies TraceHistoryAfter)
      }
      if (cursor.epoch !== live.epoch || cursor.seq > messages.length) {throw staleTranscript()}
      const limit = Number(c.req.query('end') ?? messages.length)
      if (!Number.isSafeInteger(limit) || limit < cursor.seq || limit > messages.length) {throw staleTranscript()}
      const end = pageEnd(messages, cursor.seq, pageBytes, compact, limit)
      const page = readPage(live.view, cursor.seq, end)
      return c.json({ messages: page, after: end < limit ? formatCursor({ epoch: live.epoch, seq: end }) : null } satisfies SessionHistoryAfter)
    }
    const epoch = summary ? live.transcriptEpoch : live.epoch
    if (cursor.epoch !== epoch || cursor.seq > messages.length) {throw staleTranscript()}
    if (summary) {
      const page = summaryPage(messages, cursor.seq, notice)
      return c.json({ messages: page.messages, before: beforeCursor(epoch, page.start) } satisfies TraceHistory)
    }
    const start = pageStart(messages, cursor.seq, pageBytes, compact)
    const page = readPage(live.view, start, cursor.seq)
    return c.json({ messages: page, before: beforeCursor(live.epoch, start) } satisfies SessionHistory)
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
    const { summary, compact, plain, notice, views } = presentation(c)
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
          if (entry.record.type === 'bangent_reset' || ((compact || summary) && entry.record.type === 'bangent_messages')) {await reset(); break}
          if (!views && entry.record.type === 'bangent_answer') {continue}
          if (summary && (entry.record.type === 'turn_end' || entry.record.type === 'agent_end')) {continue}
          const projected = plain ? readableRecord(entry, notice()) : entry.record
          const visible = projectRecord(projected, live.view, views, notice, compact || summary)
          const record = summary ? lightRecord(visible) : visible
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
    response.headers.set('cache-control', 'private, no-store, no-cache, no-transform')
    response.headers.set('x-accel-buffering', 'no')
    return response
  })
}
