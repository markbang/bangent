import { expiredProjectDefault, interactiveIntent, interactiveTurn } from '@bangent/protocol'
import { emptyAnswer, readableReply, readableStreaming } from './readable-reply'
import type { ReplyNotice } from './readable-reply'
import type { AgentMessage, AssistantMessage, JsonObject, SessionRecord, SessionView, TextContent, TraceDetails, TraceMessage, TraceSummaryContent } from '@bangent/protocol'

/** JSON bytes of one page of Pi's messages read with a cursor: a few screens, quick to draw, not the whole transcript. */
export const pageBytes = 64_000

/** JSON bytes of the newest page a snapshot carries: what the first screen draws before reading ahead. */
export const snapshotBytes = 32_000
export const snapshotTurns = 16

/** Many short replies can cost more to lay out than one long one. Keep earlier turns on the history cursor. */
export function snapshotStart(messages: ReadonlyArray<AgentMessage>, compact: boolean): number {
  const start = pageStart(messages, messages.length, snapshotBytes, compact)
  if (!compact) {return start}
  let turns = 0
  for (let i = messages.length - 1; i > start; i--) {
    if (messages[i].role === 'user' && ++turns === snapshotTurns) {return i}
  }
  return start
}

const bytesOf = (message: unknown) => JSON.stringify(message).length
const summaryPageMessages = 64
export const compactTargetLength = 512

export function toolTarget(args: JsonObject) {
  for (const key of ['path', 'file_path', 'command', 'pattern']) {
    const value = args[key]
    if (typeof value === 'string' && value !== '') {return { key, value }}
  }
}

/** Keep the call, its display target, and its result status, not the payloads. */
export function compactMessage(message: AgentMessage): AgentMessage {
  if (message.role === 'toolResult') {
    const { toolCallId, toolName, isError, timestamp, details } = message
    const expired = toolName === 'project_default' && isError && details === expiredProjectDefault
    return { role: 'toolResult', toolCallId, toolName, isError, timestamp, content: [], outputDeferred: true, ...(expired && { details }) }
  }
  if (message.role !== 'assistant') {return message}
  return { ...message, content: message.content.map((block) => {
    if (block.type !== 'toolCall') {return block}
    const args: JsonObject = {}
    const target = toolTarget(block.arguments)
    if (target) {
      const { key, value } = target
      args[key] = value.length > compactTargetLength ? `${value.slice(0, compactTargetLength)}...` : value
    }
    return { ...block, arguments: args }
  }) }
}

export function compactPage(messages: ReadonlyArray<AgentMessage>, start: number, end = messages.length, notice?: string): Array<AgentMessage> {
  let interactive = interactiveTurn(messages, start)
  return messages.slice(start, end).map(message => {
    interactive = interactiveIntent(message) ?? interactive
    const entry = compactMessage(message)
    if (entry.role === 'assistant' && !entry.bangentView && interactive) {return notice ? readableReply(entry, notice) : { ...entry, interactiveReply: true }}
    return entry
  })
}

/** Keep the original message positions and reply text; replace each folded span with counts. */
export function summarizeMessage(message: AgentMessage): TraceMessage {
  if (message.role !== 'assistant') {return compactMessage(message)}
  const content: Array<(TextContent & { contentIndex: number }) | TraceSummaryContent> = []
  message.content.forEach((block, contentIndex) => {
    if (block.type === 'text') {
      if (block.text.trim() !== '') {content.push({ type: 'text', text: block.text, contentIndex })}
      return
    }
    if (block.type === 'thinking' && block.thinking.trim() === '') {return}
    const last = content.at(-1)
    const span: TraceSummaryContent = last?.type === 'traceSummary' ? last : { type: 'traceSummary', contentIndex, endIndex: contentIndex, calls: [], thoughts: 0 }
    if (span !== last) {content.push(span)}
    span.endIndex = contentIndex + 1
    if (block.type === 'toolCall') {span.calls.push(block.id)} else {span.thoughts++}
  })
  const { bangentView: _view, bangentProposal: _proposal, interactiveUnavailable: _failed, originalReplyId: _original, ...plain } = message
  return { ...plain, content }
}

export function summaryView(view: SessionView): SessionView {
  const streaming = readableStreaming(view)
  return {
    ...view,
    currentAnswer: undefined,
    streaming: streaming && lightStreaming(streaming),
    partialArgs: {},
    tools: Object.fromEntries(Object.entries(view.tools).map(([id, { toolName, running, isError, durationMs }]) =>
      [id, { toolCallId: id, toolName, running, isError, durationMs, args: {} }],
    )),
  }
}

function lightStreaming(message: AssistantMessage): AssistantMessage {
  return { ...message, content: message.content.map((block) => {
    if (block.type === 'toolCall') {return { type: block.type, id: block.id, name: block.name, arguments: {} }}
    if (block.type === 'thinking') {return { type: block.type, thinking: '' }}
    return block
  }) }
}

export function traceDetails(messages: ReadonlyArray<AgentMessage>, from: number, end: number): TraceDetails {
  const assistants: TraceDetails['assistants'] = []
  let next = from
  let bytes = 0
  for (; next < end && next - from < summaryPageMessages; next++) {
    const entryAtIndex = messages[next]
    if (entryAtIndex.role !== 'assistant') {continue}
    const content = entryAtIndex.content.flatMap((block, contentIndex) => block.type === 'text' ? [] : [{ ...block, contentIndex }])
    if (!content.length) {continue}
    const entry = { index: next, content }
    const size = bytesOf(entry)
    if (bytes > 0 && bytes + size > pageBytes) {break}
    bytes += size
    assistants.push(entry)
  }
  return { assistants, next: next < end ? next : null }
}

export function lightRecord(record: SessionRecord) {
  switch (record.type) {
    case 'message_end': return { ...record, message: summarizeMessage(record.message) }
    case 'message_start': return record.message.role === 'assistant' ? { ...record, message: lightStreaming(record.message) } : undefined
    case 'message_update': {
      const event = record.assistantMessageEvent
      if (event.type === 'toolcall_delta' || event.type === 'thinking_delta') {return undefined}
      if (event.type === 'thinking_end') {return { ...record, assistantMessageEvent: { ...event, content: '' } }}
      if (event.type === 'toolcall_end') {
        const { id, name } = event.toolCall
        return { ...record, assistantMessageEvent: { ...event, toolCall: { type: 'toolCall', id, name, arguments: {} } } }
      }
      return record
    }
    case 'tool_execution_start': return { ...record, args: {} }
    case 'tool_execution_end': {
      const { toolCallId, toolName, isError, durationMs } = record
      return { type: record.type, toolCallId, toolName, isError, durationMs }
    }
    case 'tool_execution_update':
    case 'agent_end':
    case 'turn_end': return undefined
    default: return record
  }
}

/** Charge the original summaries first. Clipping a reply must not move a cursor or renumber a trace slot. */
function readableSummaries(messages: ReadonlyArray<AgentMessage>, start: number, page: Array<TraceMessage>, notice: ReplyNotice) {
  let interactive = interactiveTurn(messages, start)
  for (let i = 0; i < page.length; i++) {
    const message = messages[start + i]
    interactive = interactiveIntent(message) ?? interactive
    if (message.role !== 'assistant') {continue}
    if (message.originalReplyId) {page[i] = summarizeMessage({ ...message, content: [{ type: 'text', text: notice(message) }] })}
    else if (interactive || emptyAnswer(message)) {page[i] = summarizeMessage(readableReply(message, notice(message)))}
  }
  return page
}

/** Keep work on the newest page bounded by message count even when most rows are small stubs. */
export function summaryPage(messages: ReadonlyArray<AgentMessage>, end: number, notice: ReplyNotice) {
  const page: Array<TraceMessage> = []
  let start = end
  let bytes = 0
  while (start > 0 && page.length < summaryPageMessages) {
    const entry = summarizeMessage(messages[start - 1])
    const size = bytesOf(entry)
    if (bytes > 0 && bytes + size > pageBytes) {break}
    start--
    bytes += size
    page.push(entry)
  }
  // Results belong with the assistant whose calls they answer, as in the raw and compact pages.
  while (start > 0 && messages[start].role === 'toolResult') {page.push(summarizeMessage(messages[--start]))}
  return { start, messages: readableSummaries(messages, start, page.reverse(), notice) }
}

/** The summary page that starts at `start`, read forward under the same caps, never ending between a call and its results. */
export function summaryPageAfter(messages: ReadonlyArray<AgentMessage>, start: number, notice: ReplyNotice) {
  const page: Array<TraceMessage> = []
  let end = start
  let bytes = 0
  while (end < messages.length && page.length < summaryPageMessages && bytes < pageBytes) {
    const entry = summarizeMessage(messages[end++])
    bytes += bytesOf(entry)
    page.push(entry)
  }
  while (end < messages.length && messages[end].role === 'toolResult') {page.push(summarizeMessage(messages[end++]))}
  return { end, messages: readableSummaries(messages, start, page, notice) }
}

/**
 * Where a page that starts at Pi message `start` ends: at the message that brings it to `budget` bytes, or the newest, and
 * never between a tool call and its result. It includes the message that crosses the budget, so the conversation below a
 * restored position is never a few short rows before a long one.
 */
export function pageEnd(messages: ReadonlyArray<AgentMessage>, start: number, budget = pageBytes, compact = false, limit = messages.length): number {
  let end = start
  let bytes = 0
  while (end < limit && bytes < budget) {
    bytes += bytesOf(compact ? compactMessage(messages[end]) : messages[end])
    end++
  }
  while (end < limit && messages[end].role === 'toolResult') {end++}
  return end
}

/**
 * The index a page ending at `end` starts at: as many of the messages before it as fit in `budget`. A page never starts on a
 * tool result, which cannot render without the call before it, and always carries at least one message.
 */
export function pageStart(messages: ReadonlyArray<AgentMessage>, end: number, budget = pageBytes, compact = false): number {
  let start = end
  let bytes = 0
  while (start > 0) {
    const message = messages[start - 1]
    const size = bytesOf(compact ? compactMessage(message) : message)
    if (bytes > 0 && bytes + size > budget) {break}
    start--
    bytes += size
  }
  while (start > 0 && messages[start].role === 'toolResult') {start--}
  return start
}
