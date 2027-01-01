import { answerReaderHeader, foldedTranscript, parseCursor, parseViewProgram, richViewsHeader } from '@bangent/protocol';
import type { AgentMessage, CurrentAnswer, SessionRecord, SessionSearchBody, SessionSearchHit, SessionView, ViewCapability } from '@bangent/protocol';
import { listNoticeFor } from '../src/pi/printed-program'
import { foldedPage } from '../src/sessions/folded-page'
import { compactPage, lightRecord, pageEnd, pageStart, snapshotStart, summaryPage, summaryPageAfter, summaryView, toolTarget, traceDetails } from '../src/sessions/transcript-page'
import { ClientError, sha256 } from './contracts'

const noop = () => {}
const stale = () => new ClientError('stale-cursor', 409)
const notice = () => 'No readable answer. Please try again.'

function presentation(request: Request) {
  const params = new URL(request.url).searchParams
  const only = (name: string, value: string) => params.getAll(name).length === 1 && params.get(name) === value
  const summary = params.getAll('trace').includes('summary')
  const compact = only('compact', '1')
  const folded = compact && !summary && request.headers.get('accept') === foldedTranscript
  const enabled = compact && !summary && only('openui', '2') && request.headers.has(answerReaderHeader)
  const mode: ViewCapability = !only('collections', '1') ? 'scalar' : request.headers.get(richViewsHeader) === '1' ? 'rich' : 'collections'
  function answer(current?: CurrentAnswer | null) {
    return enabled && current && parseViewProgram(current.program, mode) ? current : undefined
  }
  function project(message: AgentMessage): AgentMessage {
    if (message.role !== 'assistant') {return message}
    const { bangentView, bangentProposal, originalReplyId, ...plain } = message
    if (originalReplyId) {
      const text = listNoticeFor(request.headers.get('accept-language') === 'zh')
      return { ...plain, content: [{ type: 'text', text }], ...(enabled && mode !== 'scalar' && { originalReplyId }) }
    }
    if (!enabled || message.stopReason !== 'stop') {return plain}
    if (bangentView?.version === 2 && parseViewProgram(bangentView.program, mode)) {return { ...plain, bangentView }}
    return bangentProposal && mode === 'rich' ? { ...plain, bangentProposal } : plain
  }
  function readPage(view: SessionView, start: number, end: number) {
    const page = compact ? compactPage(view.messages, start, end) : view.messages.slice(start, end)
    return page.map(project)
  }
  function record(item: SessionRecord) {
    if (item.type === 'bangent_answer') {return { type: item.type, currentAnswer: answer(item.currentAnswer) ?? null }}
    if (item.type === 'message_end' || item.type === 'message_start') {item = { ...item, message: project(item.message) }}
    return summary ? lightRecord(item) : item
  }
  return { summary, folded, compact, answer, readPage, record }
}

export class Events {
  readonly epoch = crypto.randomUUID()
  private seq = 0
  private records: Array<{ seq: number; record: SessionRecord; size: number }> = []
  private bytes = 0
  private listeners = new Set<(item: SessionRecord, seq: number) => void>()
  get cursor() {return `${this.epoch}:${this.seq}`}
  send(record: SessionRecord) {
    const seq = ++this.seq
    const size = JSON.stringify(record).length
    this.bytes += size
    this.records.push({ seq, record, size })
    while (this.bytes > 512_000 || this.records.length > 256) {this.bytes -= this.records.shift()?.size ?? 0}
    for (const send of this.listeners) {send(record, seq)}
  }
  stream(request: Request) {
    const { record } = presentation(request)
    const raw = request.headers.get('Last-Event-ID') || new URL(request.url).searchParams.get('cursor')
    const cursor = raw && parseCursor(raw)
    const encoder = new TextEncoder()
    let close = noop
    const body = new ReadableStream<Uint8Array>({
      start: controller => {
        let closed = false
        const send = (item: SessionRecord, seq: number) => {
          if (closed) {return}
          const value = record(item)
          if (!value) {return}
          if ((controller.desiredSize ?? 0) <= 0) {controller.close(); close(); return}
          controller.enqueue(encoder.encode(`id: ${this.epoch}:${seq}\ndata: ${JSON.stringify(value)}\n\n`))
          if (item.type === 'bangent_reset') {controller.close(); close()}
        }
        const timer = setInterval(() => {
          if ((controller.desiredSize ?? 0) > 0) {controller.enqueue(encoder.encode(': ping\n\n'))}
        }, 15_000)
        close = () => {closed = true; clearInterval(timer); this.listeners.delete(send)}
        controller.enqueue(encoder.encode(': connected\n\n'))
        this.listeners.add(send)
        if (!raw) {return}
        if (!cursor || cursor.epoch !== this.epoch || cursor.seq > this.seq || cursor.seq < this.seq - this.records.length) {
          send({ type: 'bangent_reset' }, this.seq)
        } else {
          for (const entry of this.records) {if (entry.seq > cursor.seq) {send(entry.record, entry.seq)}}
        }
      }, cancel: () => close(),
    }, { highWaterMark: 1024 * 1024, size: item => item?.byteLength ?? 0 })
    return new Response(body, { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'private, no-store' } })
  }
}

export function page(request: Request, view: SessionView, epoch: string, op: string) {
  const { messages } = view
  const { compact, summary, folded, answer, readPage } = presentation(request)
  const query = new URL(request.url).searchParams
  const traceEpoch = epoch
  if (query.has('traceEpoch') && query.get('traceEpoch') !== traceEpoch) {throw stale()}
  if (op === 'tool-result') {
    const call = query.get('call')
    const found = messages.findLast(message => message.role === 'toolResult' && message.toolCallId === call)
    if (found?.role !== 'toolResult') {throw new ClientError('not-found', 404)}
    return { content: found.content, details: found.details }
  }
  const direction = !op ? 'snapshot' : query.has('after') ? 'after' : 'before'
  let boundary = messages.length
  if (op) {
    const cursor = parseCursor(query.get(op === 'trace' ? 'from' : direction) ?? '')
    if (!cursor) {throw new ClientError('invalid-cursor')}
    if (cursor.epoch !== epoch || cursor.seq > messages.length) {throw stale()}
    boundary = cursor.seq
    if (op === 'trace') {
      const end = Number(query.get('end'))
      if (!Number.isInteger(end) || end <= boundary || end > messages.length) {throw new ClientError('invalid-cursor')}
      return traceDetails(messages, boundary, end)
    }
  }
  const outer = folded && foldedPage({ view, epoch, traceEpoch, readPage }, direction, boundary)
  if (direction === 'after') {
    const result = summary ? summaryPageAfter(messages, boundary, notice) : outer || undefined
    const limit = result ? messages.length : Number(query.get('end') ?? messages.length)
    if (!Number.isSafeInteger(limit) || limit < boundary || limit > messages.length) {throw stale()}
    const end = result?.end ?? pageEnd(messages, boundary, undefined, compact, limit)
    return { messages: result?.messages ?? readPage(view, boundary, end), after: end < limit ? `${epoch}:${end}` : null, ...(outer && { start: outer.start }) }
  }
  const result = summary ? summaryPage(messages, boundary, notice) : outer || undefined
  const start = result?.start ?? (op ? pageStart(messages, boundary, undefined, compact) : snapshotStart(messages, compact))
  const before = start ? `${epoch}:${start}` : null
  const shown = result?.messages ?? readPage(view, start, boundary)
  return op ? { messages: shown, before } : {
    view: { ...(summary ? summaryView(view) : view), currentAnswer: answer(view.currentAnswer), messages: shown }, history: { before }, traceEpoch,
  }
}

function* fields(message: AgentMessage, summary: boolean) {
  if (message.role === 'bashExecution') {
    yield { text: message.command, field: 'bash-command' as const, contentIndex: 0 }
    yield { text: message.output, field: 'bash-output' as const, contentIndex: 0 }
  } else if ('summary' in message) {yield { text: message.summary, field: 'summary' as const, contentIndex: 0 }}
  else if (typeof message.content === 'string') {yield { text: message.content, field: 'text' as const, contentIndex: 0 }}
  else {
    for (const [contentIndex, block] of message.content.entries()) {
      if (block.type === 'text') {
        if (message.role === 'toolResult') {
          if (summary || message.toolName !== 'follow_up') {yield { text: block.text, field: 'tool-output' as const, contentIndex, toolCallId: message.toolCallId }}
        } else {yield { text: block.text, field: 'text' as const, contentIndex }}
      }
      if (block.type === 'thinking' && !block.redacted) {yield { text: block.thinking, field: 'thinking' as const, contentIndex }}
      if (block.type === 'toolCall' && (summary || !['project_default', 'follow_up'].includes(block.name))) {
        const toolCallId = block.id
        yield { text: block.name, field: 'tool-name' as const, toolCallId, contentIndex }
        const target = toolTarget(block.arguments)
        if (target) {yield { text: summary ? target.value : target.value.slice(0, 512), field: 'tool-target' as const, toolCallId, contentIndex }}
      }
    }
  }
}

export async function search(messages: Array<AgentMessage>, traceEpoch: string, { query, view = 'compact', cursor }: SessionSearchBody) {
  if (typeof query !== 'string' || !query.trim() || query.length > 256 || !['compact', 'summary'].includes(view)) {throw new ClientError('invalid-query')}
  const key = await sha256(JSON.stringify([traceEpoch, query, view]))
  const [hash, end, start, skip] = cursor ? String(cursor).split(':') : [key, messages.length, 0, 0]
  if (key !== hash || ![end, start, skip].every(n => Number.isSafeInteger(+n) && +n >= 0) || +end > messages.length) {throw stale()}
  const pattern = new RegExp(RegExp.escape(query), 'giu')
  const hits: Array<SessionSearchHit> = []
  let bytes = 0
  for (let i = +start; i < +end; i++) {
    let found = 0
    if (bytes > 512_000 || i - +start >= 512) {return { hits, traceEpoch, next: `${key}:${end}:${i}:0` }}
    for (const { text, ...location } of fields(messages[i], view === 'summary')) {
      bytes += text.length
      let matchIndex = 0
      for (const match of text.matchAll(pattern)) {
        const index = matchIndex++
        if (i === +start && found++ < +skip) {continue}
        if (i !== +start) {found++}
        hits.push({ ...location, messageIndex: i, matchIndex: index, offset: match.index, length: match[0].length, before: `${traceEpoch}:${i + 1}` })
        if (hits.length >= 64) {return { hits, traceEpoch, next: `${key}:${end}:${i}:${found}` }}
      }
    }
  }
  return { hits, traceEpoch, next: null }
}
