import { interactiveIntent, interactiveMarker, interactiveTurn } from '@bangent/protocol'
import type { AssistantMessage, SessionRecord, SessionView } from '@bangent/protocol'

// A slot can start its own marker or continue one from a previous slot. Only the
// opening ticks can overlap. `end` is relative to this chunk (possibly negative).
type Boundary = { head: boolean; prefixes: Array<number>; end: number }
const initial: Boundary = { head: true, prefixes: [], end: 0 }
const hidden = (state: Boundary) => state.prefixes[0] === interactiveMarker.length

function advance({ head, prefixes }: Boundary, text: string): Boundary {
  if (prefixes[0] === interactiveMarker.length) {return { head, prefixes, end: 0 }}
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (prefixes.length) {
      prefixes = prefixes.filter(n => interactiveMarker[n] === ch.toLowerCase()).map(n => n + 1)
      if (prefixes[0] === interactiveMarker.length) {return { head: false, prefixes, end: i + 1 - interactiveMarker.length }}
    }
    if (head && ch === '`') {prefixes = [...prefixes, 1]}
    head = ch === '\n' || ch === '\r' || ch === '\u2028' || ch === '\u2029' || (head && (ch === ' ' || ch === '\t'))
  }
  return { head, prefixes, end: text.length - (prefixes[0] ?? 0) }
}

/** Keep the original text slots, including empty ones, so a hit still points to the same UTF-16 offset. */
export function readableReply(message: AssistantMessage, notice?: string, streaming = false): AssistantMessage {
  let state = initial
  let offset = 0
  for (const part of message.content) {
    if (part.type !== 'text') {continue}
    state = advance({ ...state, head: true }, part.text)
    if (hidden(state)) {break}
    offset += part.text.length
  }
  const pending = state.prefixes[0]
  if (!pending) {return message}
  const limit = hidden(state) ? offset + state.end : offset - pending
  const parts: Array<string> = []
  let remaining = limit
  for (const part of message.content) {
    if (remaining <= 0) {break}
    if (part.type !== 'text') {continue}
    parts.push(part.text.slice(0, remaining))
    remaining -= part.text.length
  }
  const answer = parts.join('').trimEnd()
  // A final closing Markdown fence, unlike a still-ambiguous delta, is ordinary text.
  if (!streaming && pending === 3 && (answer.match(/```/g)?.length ?? 0) % 2 === 1) {return message}
  let fallback = !answer && (message.stopReason === 'stop' || message.stopReason === 'length') ? notice : undefined
  remaining = answer.length
  const content = message.content.map(part => {
    if (part.type !== 'text') {return part}
    const text = fallback ?? part.text.slice(0, remaining)
    fallback = undefined
    remaining = Math.max(0, remaining - part.text.length)
    return { ...part, text }
  })
  return { ...message, content }
}

export function readableStreaming(view: SessionView) {
  return view.streaming && interactiveTurn(view.messages, view.messages.length) ? readableReply(view.streaming, undefined, true) : view.streaming
}

export type ReplyProjection = { interactive?: boolean; readableText?: string }

/** Decide each delta once, before insertion in the replay ring. No reader, language or prior transcript is retained. */
export class ReplyStream {
  #interactive = false
  #firstReply: boolean | undefined
  #before = initial
  #current = initial
  #held = ''

  #startSlot() {
    this.#before = this.#current = { ...this.#current, head: true }
    this.#held = ''
  }

  capture(record: SessionRecord): ReplyProjection | undefined {
    switch (record.type) {
      case 'bangent_messages':
        this.#interactive = interactiveTurn(record.messages, record.messages.length)
        break
      case 'agent_start':
        this.#firstReply = undefined
        break
      case 'agent_end':
        return { interactive: this.#firstReply ?? this.#interactive }
      case 'message_start':
        if (record.message.role !== 'assistant') {break}
        this.#firstReply ??= this.#interactive
        if (!this.#interactive) {break}
        this.#current = initial
        this.#startSlot()
        for (const part of record.message.content) {
          if (part.type === 'text') {this.#startSlot(); this.#delta(part.text)}
        }
        return { interactive: true }
      case 'message_end':
        this.#interactive = interactiveIntent(record.message) ?? this.#interactive
        return { interactive: this.#interactive }
      case 'turn_end':
        return { interactive: this.#interactive }
      case 'message_update': {
        if (!this.#interactive) {break}
        const event = record.assistantMessageEvent
        if (event.type === 'text_start') {this.#startSlot()}
        if (event.type === 'text_delta') {return this.#delta(event.delta)}
        if (event.type === 'text_end') {
          // Pi replaces this slot, rather than appending to it.
          this.#current = this.#before
          this.#held = ''
          return this.#delta(event.content)
        }
        break
      }
      default: break
    }
  }

  #delta(text: string): ReplyProjection | undefined {
    if (hidden(this.#current)) {return { readableText: '' }}
    this.#current = advance(this.#current, text)
    if (!this.#held && this.#current.end === text.length) {return}
    const pending = this.#held + text
    const end = Math.max(0, this.#held.length + this.#current.end)
    this.#held = hidden(this.#current) ? '' : pending.slice(end)
    return { readableText: pending.slice(0, end) }
  }
}

export function readableRecord({ record, interactive, readableText }: ReplyProjection & { record: SessionRecord }, notice: string): SessionRecord {
  if (record.type === 'message_update' && readableText !== undefined) {
    const event = record.assistantMessageEvent
    if (event.type === 'text_delta') {return { ...record, assistantMessageEvent: { ...event, delta: readableText } }}
    if (event.type === 'text_end') {return { ...record, assistantMessageEvent: { ...event, content: readableText } }}
  }
  if (record.type === 'agent_end') {
    const messages = record.messages.map(message => {
      interactive = interactiveIntent(message) ?? interactive
      return interactive && message.role === 'assistant' ? readableReply(message) : message
    })
    return { ...record, messages }
  }
  if (interactive && (record.type === 'message_start' || record.type === 'message_end' || record.type === 'turn_end') && record.message.role === 'assistant') {
    return { ...record, message: readableReply(record.message, record.type === 'message_end' ? notice : undefined, record.type === 'message_start') }
  }
  return record
}
