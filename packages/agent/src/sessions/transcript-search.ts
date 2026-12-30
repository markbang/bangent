import { constantTimeEqual, formatCursor, interactiveAnswer, interactiveIntent, maxSessionSearchQueryLength } from '@bangent/protocol'
import type { AgentMessage, JsonObject, SessionSearchAnswer, SessionSearchBody, SessionSearchHit, SessionSearchView, ImageContent, TextContent } from '@bangent/protocol'
import { ApiError } from '@bangent/internal/http'
import { compactTargetLength, toolTarget } from './transcript-page'

export const searchBodyBytes = 4096
const maxMessages = 32
const maxSlots = 128
const maxUnits = 32_768
const maxHits = 32
const maxReturnedCallIdLength = 1024
const windowStarts = 4096

const cursorPattern = /^2\.(\d{1,15}\.){5}[0-3]\.[A-Za-z0-9_-]{43}$/
const encoder = new TextEncoder()
const stale = () => new ApiError(409, 'stale-cursor', 'The search cannot be resumed; start a new search.')

type SearchRequest = SessionSearchBody & { view: SessionSearchView }

export function parseSearch({ query, cursor, view = 'compact', ...rest }: JsonObject): SearchRequest {
  if (typeof query !== 'string' || query.length > maxSessionSearchQueryLength || /[\uD800-\uDFFF]/u.test(query)) {
    throw new ApiError(400, 'invalid-body', `"query" must be a Unicode string of at most ${maxSessionSearchQueryLength} UTF-16 units.`)
  }
  if ((view !== 'compact' && view !== 'summary') || Object.keys(rest).length > 0) {
    throw new ApiError(400, 'invalid-body', 'Send only "query", optional "cursor", and optional "view" ("compact" or "summary").')
  }
  if (cursor !== undefined && (typeof cursor !== 'string' || !cursorPattern.test(cursor))) {
    throw new ApiError(400, 'invalid-cursor', 'Send the search response’s "next" cursor, or omit it to start a new search.')
  }
  return { query, cursor, view }
}

const textAt = (content: string | ReadonlyArray<TextContent | ImageContent>, index: number) => {
  if (typeof content === 'string') {return content}
  const block = content[index]
  return block?.type === 'text' ? block.text : undefined
}

function toolDiff(message: Extract<AgentMessage, { role: 'toolResult' }>, view: SessionSearchView) {
  const { details, isError } = message
  if (isError || !details || typeof details !== 'object') {return undefined}
  if ('patch' in details && typeof details.patch === 'string' && details.patch !== '') {return details.patch}
  if (view === 'summary' && 'diff' in details && typeof details.diff === 'string' && details.diff !== '') {return details.diff}
}

type Source = { text: string; field: SessionSearchHit['field']; contentIndex: number; toolCallId?: string }
type SearchableMessage = { count: number; source: (slot: number) => Source | undefined }
const callLocation = (toolCallId: string) => toolCallId.length <= maxReturnedCallIdLength ? { toolCallId } : {}

/** Index candidate fields directly: even a single message with many non-text blocks must yield to the next batch. */
function searchable(message: AgentMessage, view: SessionSearchView): SearchableMessage {
  switch (message.role) {
    case 'user':
    case 'custom': {
      if (message.role === 'custom' && !message.display) {break}
      return { count: typeof message.content === 'string' ? 1 : message.content.length, source: (contentIndex) => {
        const text = textAt(message.content, contentIndex)
        if (text !== undefined) {return { text, contentIndex, field: message.role === 'user' ? 'text' : 'note' }}
      } }
    }
    case 'assistant':
      return { count: message.content.length * 2, source: (slot) => {
        const contentIndex = Math.floor(slot / 2)
        const block = message.content[contentIndex]
        // Web replaces the whole follow-up step with a localized label, not a searchable trace.
        if (view === 'compact' && block.type === 'toolCall' && block.name === 'follow_up') {return}
        if (slot % 2 === 0) {
          if (block.type === 'text') {return { text: block.text, contentIndex, field: 'text' }}
          if (block.type === 'thinking' && !block.redacted) {return { text: block.thinking, contentIndex, field: 'thinking' }}
          if (block.type === 'toolCall') {
            if (view === 'compact' && block.name === 'project_default') {return}
            return { text: block.name, contentIndex, field: 'tool-name', ...callLocation(block.id) }
          }
        } else if (block.type === 'toolCall') {
          const target = toolTarget(block.arguments)
          if (target) {
            const text = view === 'compact' ? target.value.slice(0, compactTargetLength) : target.value
            return { text, contentIndex, field: 'tool-target', ...callLocation(block.id) }
          }
        }
      } }
    case 'toolResult': {
      if (view === 'compact' && message.toolName === 'follow_up') {break}
      const call = callLocation(message.toolCallId)
      const diff = toolDiff(message, view)
      if (diff !== undefined) {return { count: 1, source: () => ({ text: diff, field: 'tool-diff', contentIndex: 0, ...call }) }}
      return { count: message.content.length, source: (contentIndex) => {
        const text = textAt(message.content, contentIndex)
        if (text !== undefined) {return { text, contentIndex, field: 'tool-output', ...call }}
      } }
    }
    case 'bashExecution':
      return { count: 2, source: (slot) => slot === 0
        ? { text: message.command, field: 'bash-command', contentIndex: 0 }
        : { text: message.output, field: 'bash-output', contentIndex: 0 } }
    case 'branchSummary':
    case 'compactionSummary':
      return { count: 1, source: () => ({ text: message.summary, field: 'summary', contentIndex: 0 }) }
    case 'system': break
  }
  return { count: 0, source: () => undefined }
}

const startsInsidePair = (text: string, at: number) => {
  const left = text.charCodeAt(at - 1)
  const right = text.charCodeAt(at)
  return left >= 0xD8_00 && left <= 0xDB_FF && right >= 0xDC_00 && right <= 0xDF_FF
}

/** An authenticated position, not stored search state. The private MAC key prevents offline guesses of a query from a cursor. */
export function createTranscriptSearch() {
  const key = crypto.getRandomValues(new Uint8Array(32))
  return ({ sessionId, epoch, traceEpoch, messages }: {
    sessionId: string; epoch: string; traceEpoch: string; messages: ReadonlyArray<AgentMessage>
  }, { query, cursor, view }: SearchRequest): SessionSearchAnswer => {
    const mac = (position: string) => new Bun.CryptoHasher('sha256', key)
      .update(JSON.stringify([sessionId, traceEpoch, view, query, position])).digest('base64url')
    let end = messages.length
    let messageIndex = 0
    let slot = 0
    let offset = 0
    let matchIndex = 0
    // Carry turn intent and a hidden program tail across batches, without rescanning earlier slots.
    let interactive = false
    let hidden = false
    let earlierFence = false
    if (cursor !== undefined) {
      const separator = cursor.lastIndexOf('.')
      const position = cursor.slice(0, separator)
      if (!constantTimeEqual(encoder.encode(mac(position)), encoder.encode(cursor.slice(separator + 1)))) {throw stale()}
      const [, ceiling, message, field, start, occurrence, mode] = position.split('.').map(Number)
      interactive = mode !== 0
      hidden = mode === 2
      earlierFence = mode === 3
      end = ceiling
      messageIndex = message
      slot = field
      offset = start
      matchIndex = occurrence
      if (end > messages.length || messageIndex >= end) {throw stale()}
    }
    const hits: Array<SessionSearchHit> = []
    const needle = query.trim()
    if (needle === '') {return { hits, next: null, traceEpoch }}
    const pattern = new RegExp(needle.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`), 'giu')
    let units = 0
    let slots = 0
    const stop = Math.min(messageIndex + maxMessages, end)
    for (; messageIndex < stop; messageIndex++) {
      const message = messages[messageIndex]
      const { count, source } = searchable(message, view)
      interactive = interactiveIntent(message) ?? interactive
      for (; slot < count; slot++) {
        if (slots === maxSlots || units === maxUnits || hits.length === maxHits) {return more()}
        slots++
        const item = source(slot)
        if (item !== undefined) {
          const { text, ...location } = item
          // Look past the query overlap for a split control fence, still inside the scan budget.
          const lookahead = interactive && message.role === 'assistant' && location.field === 'text' ? 16 : 0
          while (offset < text.length && !(lookahead && hidden)) {
            const width = Math.min(windowStarts, text.length - offset, maxUnits - units - needle.length - 2 * lookahead)
            if (width <= 0 || hits.length === maxHits) {return more()}
            const sample = text.slice(offset, offset + width + needle.length + lookahead)
            units += sample.length
            const atEnd = offset + sample.length === text.length
            let continuation = ''
            let truncated = false
            // A possible marker can arrive one character at a time. Charge every peek;
            // if the batch ends first, retry this window before publishing any hits.
            if (lookahead && atEnd && sample.slice(-lookahead).includes('`') && message.role === 'assistant') {
              const endIndex = Math.min(message.content.length, location.contentIndex + 1 + lookahead)
              for (let i = location.contentIndex + 1; i < endIndex && continuation.length < lookahead; i++) {
                if (slots === maxSlots) {return more()}
                slots++
                const next = message.content[i]
                if (next.type === 'text') {continuation += next.text.slice(0, lookahead - continuation.length)}
              }
              units += continuation.length
              truncated = endIndex < message.content.length && continuation.length < lookahead
            }
            const answer = lookahead ? interactiveAnswer(sample, atEnd, continuation, { earlierFence, truncated }) : undefined
            const window = (answer ?? sample).slice(0, width + needle.length)
            pattern.lastIndex = 0
            let consumed = width
            for (let match = pattern.exec(window); match && match.index < width; match = pattern.exec(window)) {
              const length = match[0].length
              const before = formatCursor({ epoch: view === 'summary' ? traceEpoch : epoch, seq: messageIndex + 1 })
              hits.push({ ...location, messageIndex, matchIndex: matchIndex++, offset: offset + match.index, length, before })
              if (hits.length === maxHits) {
                // Do not skip the rest of this window when the page fills halfway through it.
                consumed = pattern.lastIndex
                break
              }
              consumed = Math.max(consumed, pattern.lastIndex)
            }
            if (answer !== undefined && consumed >= answer.length) {
              hidden = true
              break
            }
            if (lookahead && !earlierFence) {earlierFence = (sample + continuation).slice(0, consumed + 2).includes('```')}
            offset += consumed
            if (startsInsidePair(text, offset)) {offset++}
          }
        }
        offset = 0
        matchIndex = 0
      }
      slot = 0
      hidden = false
      earlierFence = false
    }
    return messageIndex < end ? more() : { hits, next: null, traceEpoch }

    function more(): SessionSearchAnswer {
      const mode = hidden ? 2 : earlierFence ? 3 : Number(interactive)
      const position = `2.${end}.${messageIndex}.${slot}.${offset}.${matchIndex}.${mode}`
      return { hits, next: `${position}.${mac(position)}`, traceEpoch }
    }
  }
}
