import { ApiError, createSessionView, interactiveParts, parseCursor } from '@bangent/sdk'
import type { AgentMessage, SessionHistory, SessionSearchHit, SessionView, ToolCall } from '@bangent/sdk'
import { stepDiff, stepTarget } from './transcript'
import type { HistoryHighlight } from './transcript-search-context'
import type { api } from '../api'

export type TextMatchOffset = { start: number; end: number }
export type HistorySearchClient = Pick<typeof api.sessions, 'search' | 'history'>
export type HistorySearchScope = { sessionId: string; traceEpoch: string; query: string }
export type HistoryLocation = { view: SessionView; base: number; highlight: HistoryHighlight }

const staleHistory = () => new ApiError(409, 'stale-cursor', 'The match does not belong to the current history.')

export function searchNeedsSnapshot(error: unknown): boolean {
  return error !== null && typeof error === 'object' && 'status' in error && (error.status === 409 || error.status === 503)
}

const maxSearchRequests = 32
const maxSearchHits = 256

export type SearchContinuation = {
  cursor: string | null
  overflow: Array<SessionSearchHit>
  recent: Array<string>
}

export async function scanHistory(
  client: HistorySearchClient,
  scope: HistorySearchScope,
  signal: AbortSignal,
  onBatch: (hits: Array<SessionSearchHit>, done: boolean) => void,
  continuation?: SearchContinuation,
): Promise<SearchContinuation | undefined> {
  let cursor = continuation?.cursor ?? null
  let total = continuation?.overflow.length ?? 0
  const recent = continuation?.recent ?? []
  const traversed: Array<string> = []
  if (continuation?.overflow.length) {
    signal.throwIfAborted()
    onBatch(continuation.overflow, cursor === null)
    if (cursor === null) {return}
  }
  for (let count = 0; count < maxSearchRequests; count++) {
    signal.throwIfAborted()
    const batch = await client.search(scope.sessionId, { query: scope.query, view: 'compact', ...(cursor !== null && { cursor }) }, { signal })
    signal.throwIfAborted()
    if (batch.traceEpoch !== scope.traceEpoch) {throw staleHistory()}
    const next = batch.next
    if (next !== null && (typeof next !== 'string' || !next || next === cursor || recent.includes(next) || traversed.includes(next))) {
      throw new Error('Search cursor did not advance.')
    }
    if (batch.hits.length > maxSearchHits) {throw new Error('Search batch exceeds the client result budget.')}
    const hits = batch.hits.slice(0, maxSearchHits - total)
    const overflow = batch.hits.slice(hits.length)
    total += hits.length
    if (cursor !== null) {traversed.push(cursor)}
    cursor = next
    const done = cursor === null && overflow.length === 0
    if (hits.length || done) {onBatch(hits, done)}
    if (done) {return}
    if (total === maxSearchHits) {return { cursor, overflow, recent: [...recent, ...traversed].slice(-maxSearchRequests) }}
  }
  return { cursor, overflow: [], recent: [...recent, ...traversed].slice(-maxSearchRequests) }
}

function textSlot(content: string | ReadonlyArray<{ type: string; text?: string }>, index: number, gap = 1, first = 0): { text: string; prefix: number } | undefined {
  if (typeof content === 'string') {return index === 0 ? { text: content, prefix: 0 } : undefined}
  const block = content[index]
  if (block?.type !== 'text' || block.text === undefined) {return undefined}
  let prefix = 0
  for (let i = first; i < index; i++) {
    if (content[i].type === 'text') {prefix += (content[i].text?.length ?? 0) + gap}
  }
  return { text: block.text, prefix }
}

function callIn(message: AgentMessage, id: string) {
  return message.role === 'assistant' && message.content.some((item) => item.type === 'toolCall' && item.id === id)
}

function makeLocation(messages: Array<AgentMessage>, base: number, slot: string, range: TextMatchOffset, target: {
  messageSlot?: number; stepId?: string; output?: boolean; diff?: boolean; summary?: boolean; markdown?: boolean
} = {}): HistoryLocation {
  const view = createSessionView({ messages })
  const messageId = `m${base}`
  return {
    view,
    base,
    highlight: { messageId, slot, range, ...target },
  }
}

function checkPage(page: SessionHistory, end: number, epoch: string) {
  const start = end - page.messages.length
  const before = page.before === null ? undefined : parseCursor(page.before)
  if (start < 0 || (start === 0 ? page.before !== null : before?.seq !== start || before.epoch !== epoch)) {throw staleHistory()}
  return start
}

/** Resolve an opaque hit against the saved message and original slot, not against a similar visible string. */
export async function locateHistoryHit(client: HistorySearchClient, scope: HistorySearchScope, hit: SessionSearchHit, signal: AbortSignal): Promise<HistoryLocation> {
  const { sessionId, traceEpoch, query } = scope
  const { messageIndex, contentIndex, field, offset, length, toolCallId } = hit
  const cursor = parseCursor(hit.before)
  if (!cursor || cursor.seq !== messageIndex + 1) {throw staleHistory()}
  const { seq: end, epoch } = cursor
  const page = await client.history(sessionId, hit.before, { compact: true, openUI: true, traceEpoch, signal })
  signal.throwIfAborted()
  const start = checkPage(page, end, epoch)
  const saved = page.messages.at(-1)
  const literal = new RegExp(`^(?:${query.trim().replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)})$`, 'iu')
  const range = (text: string, prefix = 0) => {
    if (offset < 0 || length <= 0 || offset + length > text.length || !literal.test(text.slice(offset, offset + length))) {throw staleHistory()}
    return { start: prefix + offset, end: prefix + offset + length }
  }
  if ((saved?.role === 'user' && field === 'text') || (saved?.role === 'custom' && saved.display && field === 'note')) {
    const part = textSlot(saved.content, contentIndex)
    if (part) {return makeLocation([saved], messageIndex, saved.role === 'user' ? 'user' : 'note', range(part.text, part.prefix))}
  }
  if (saved?.role === 'assistant') {
    const part = saved.content[contentIndex]
    if (part?.type === 'text' && field === 'text') {
      const combined = saved.interactiveReply ? interactiveParts(saved.content)?.find(run => run.first <= contentIndex && contentIndex <= run.last) : undefined
      const prefix = combined ? textSlot(saved.content, contentIndex, 0, combined.first)?.prefix : 0
      return makeLocation([saved], messageIndex, 'markdown', range(part.text, prefix), { messageSlot: combined?.first ?? contentIndex, markdown: true })
    }
    if (part?.type === 'thinking' && !part.redacted && field === 'thinking') {
      return makeLocation([saved], messageIndex, 'thinking', range(part.thinking), { messageSlot: contentIndex })
    }
    if (part?.type === 'toolCall' && (toolCallId === undefined || toolCallId === part.id)) {
      if (field === 'tool-name') {return makeLocation([saved], messageIndex, field, range(part.name), { stepId: part.id })}
      const value = stepTarget({ id: part.id, name: part.name, args: part.arguments, status: 'done' })
      if (field === 'tool-target' && value !== undefined) {return makeLocation([saved], messageIndex, field, range(value), { stepId: part.id })}
    }
  }
  if (saved?.role === 'bashExecution' && contentIndex === 0 && (field === 'bash-command' || field === 'bash-output')) {
    return makeLocation([saved], messageIndex, field, range(field === 'bash-command' ? saved.command : saved.output), {})
  }
  if ((saved?.role === 'branchSummary' || saved?.role === 'compactionSummary') && field === 'summary' && contentIndex === 0) {
    return makeLocation([saved], messageIndex, field, range(saved.summary), { summary: true })
  }
  if (saved?.role === 'toolResult' && (toolCallId === undefined || toolCallId === saved.toolCallId) && (field === 'tool-output' || field === 'tool-diff')) {
    let at = page.messages.length - 2
    while (at >= 0 && !callIn(page.messages[at], saved.toolCallId)) {at--}
    const assistant = page.messages[at]
    const raw = await client.history(sessionId, hit.before, { traceEpoch, signal })
    signal.throwIfAborted()
    const result = raw.messages.at(-1)
    checkPage(raw, end, epoch)
    if (result?.role !== 'toolResult' || result.toolCallId !== saved.toolCallId || assistant?.role !== 'assistant') {throw staleHistory()}
    const call = assistant.content.find((part): part is ToolCall => part.type === 'toolCall' && part.id === result.toolCallId)
    if (!call) {throw staleHistory()}
    const patch = result.isError ? undefined : stepDiff({ id: call.id, name: call.name, args: call.arguments, status: 'done', output: result })
    const part = field === 'tool-diff' && contentIndex === 0 && patch !== undefined ? { text: patch, prefix: 0 }
      : field === 'tool-output' && patch === undefined ? textSlot(result.content, contentIndex) : undefined
    if (part) {
      return makeLocation([assistant, result], start + at, field, range(part.text, part.prefix), { stepId: call.id, output: true, diff: field === 'tool-diff' })
    }
  }
  throw staleHistory()
}
