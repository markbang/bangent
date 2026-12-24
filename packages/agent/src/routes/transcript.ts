import { createSessionView, formatCursor, parseCursor } from '@bangent/protocol';
import type { SessionHistory, SessionHistoryAfter, SessionSnapshot, TraceHistory, TraceHistoryAfter, TraceSnapshot } from '@bangent/protocol';
import { streamSSE } from 'hono/streaming'
import { compactPage, lightRecord, pageBytes, pageEnd, pageStart, snapshotBytes, summaryPage, summaryPageAfter, summaryView, traceDetails } from '../sessions/transcript-page'
import { createTranscriptSearch, parseSearch, searchBodyBytes } from '../sessions/transcript-search'
import { ApiError, readJson } from '@bangent/internal/http'
import { message } from './context'
import type { AgentRoutes, RouteDeps, SessionAccess } from './context'

/** The cursor of the page before one that starts at Pi message `start`; `null` when that page is the first. */
const beforeCursor = (epoch: string, start: number) => (start > 0 ? formatCursor({ epoch, seq: start }) : null)

const staleTranscript = () => new ApiError(409, 'stale-cursor', 'The transcript changed; load its snapshot again.')

export function transcriptRoutes(app: AgentRoutes, { pi, heartbeatMs, sseQueueLimit }: RouteDeps, { summary, rowOf, ensure, hostOf, liveOf }: SessionAccess) {
  const { hosts, trust } = pi
  const search = createTranscriptSearch()

  app.get('/api/sessions/:id', async (c) => {
    const row = rowOf(c)
    const base = { session: { ...summary(row), cwd: row.cwd }, draft: row.draft }
    const empty = { ...base, view: createSessionView(), cursor: null, history: { before: null } }
    const question = hosts.get(row.id) ? undefined : await trust.question(row.cwd)
    if (question) {return c.json({ ...empty, trust: question } satisfies SessionSnapshot)}
    try {
      const live = await ensure(c, row)
      const { messages, tools } = live.view
      const resultId = rowOf(c).result?.id
      if (c.req.query('trace') === 'summary') {
        const page = summaryPage(messages, messages.length)
        return c.json({
          ...base,
          view: { ...summaryView(live.view), resultId, messages: page.messages },
          cursor: live.cursor,
          history: { before: beforeCursor(live.transcriptEpoch, page.start) },
          traceEpoch: live.transcriptEpoch,
        } satisfies TraceSnapshot)
      }
      const compact = c.req.query('compact') === '1'
      const start = pageStart(messages, messages.length, snapshotBytes, compact)
      const page = compact ? compactPage(messages, start) : messages.slice(start)
      const saved = compact ? new Set(page.flatMap((entry) => entry.role === 'toolResult' ? [entry.toolCallId] : [])) : undefined
      return c.json({
        ...base,
        view: {
          ...live.view,
          resultId,
          messages: page,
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
    const rawAfter = c.req.query('after')
    const raw = rawAfter ?? c.req.query('before')
    const cursor = raw === undefined ? undefined : parseCursor(raw)
    if (!cursor) {throw new ApiError(400, 'invalid-cursor', 'Send ?before= with the `history.before` cursor of the page to load the one before it, or ?after= with a cursor to load the page from it.')}
    const traceEpoch = c.req.query('traceEpoch')
    const live = traceEpoch === undefined ? await ensure(c, row) : liveOf(row)
    if (!live || (traceEpoch !== undefined && traceEpoch !== live.transcriptEpoch)) {throw staleTranscript()}
    const { messages } = live.view
    const summary = c.req.query('trace') === 'summary'
    if (rawAfter !== undefined) {
      if (summary) {
        if (cursor.epoch !== live.transcriptEpoch || cursor.seq > messages.length) {throw staleTranscript()}
        const page = summaryPageAfter(messages, cursor.seq)
        const after = page.end < messages.length ? formatCursor({ epoch: live.transcriptEpoch, seq: page.end }) : null
        return c.json({ messages: page.messages, after } satisfies TraceHistoryAfter)
      }
      if (cursor.epoch !== live.epoch || cursor.seq > messages.length) {throw staleTranscript()}
      const compact = c.req.query('compact') === '1'
      const end = pageEnd(messages, cursor.seq, pageBytes, compact)
      const page = compact ? compactPage(messages, cursor.seq, end) : messages.slice(cursor.seq, end)
      return c.json({ messages: page, after: end < messages.length ? formatCursor({ epoch: live.epoch, seq: end }) : null } satisfies SessionHistoryAfter)
    }
    const epoch = summary ? live.transcriptEpoch : live.epoch
    if (cursor.epoch !== epoch || cursor.seq > messages.length) {throw staleTranscript()}
    if (summary) {
      const page = summaryPage(messages, cursor.seq)
      return c.json({ messages: page.messages, before: beforeCursor(epoch, page.start) } satisfies TraceHistory)
    }
    const compact = c.req.query('compact') === '1'
    const start = pageStart(messages, cursor.seq, pageBytes, compact)
    const page = compact ? compactPage(messages, start, cursor.seq) : messages.slice(start, cursor.seq)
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
          if (entry.record.type === 'bangent_reset' || ((compact || summary) && entry.record.type === 'bangent_messages')) {await reset(); break}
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
}
