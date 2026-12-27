import { interactiveIntent, interactiveMarker, interactiveTurn } from '@bangent/protocol'
import type { AssistantMessage, SessionRecord, SessionView } from '@bangent/protocol'

// A slot can start its own marker or continue one from a previous slot. Only the
// opening ticks can overlap. `end` is relative to this chunk (possibly negative).
type Boundary = { head: boolean; prefixes: Array<number>; end: number; held: string }
const initial: Boundary = { head: true, prefixes: [], end: 0, held: '' }
const hidden = (state: Boundary) => state.prefixes[0] === interactiveMarker.length

function advance({ head, prefixes, held }: Boundary, text: string): Boundary {
  if (prefixes[0] === interactiveMarker.length) {return { head, prefixes, end: 0, held: '' }}
  let waiting = held.length
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    const previous = prefixes[0] ?? 0
    const leading = head
    if (prefixes.length) {
      prefixes = prefixes.filter(n => interactiveMarker[n] === ch.toLowerCase()).map(n => n + 1)
      if (prefixes[0] === interactiveMarker.length) {return { head: false, prefixes, end: i + 1 - interactiveMarker.length, held: '' }}
    }
    if (head && ch === '`') {prefixes = [...prefixes, 1]}
    head = ch === '\n' || ch === '\r' || ch === '\u2028' || ch === '\u2029' || (head && (ch === ' ' || ch === '\t'))
    // Keep a possible separator with the opener. A newline ruling out a marker
    // finishes that line, unless it starts a fresh slot's own separator.
    if (prefixes.length) {waiting = prefixes[0] === previous + 1 ? waiting + 1 : prefixes[0]}
    else if (previous) {waiting = leading && head ? 1 : 0}
    else {waiting = head ? waiting + 1 : 0}
  }
  const end = text.length - Math.min(waiting, interactiveMarker.length - 1)
  return { head, prefixes, end, held: waiting ? (held + text).slice(held.length + end) : '' }
}

function visible(held: string, text: string, state: Boundary) {
  return (held + text).slice(0, held.length + state.end)
}

function insideFence(answer: string) {
  let width = 0
  for (const [, ticks, rest] of answer.matchAll(/^[ \t]*(`{3,})(.*)$/gm)) {
    if (!width && !rest.includes('`')) {width = ticks.length}
    else if (ticks.length >= width && !rest.trim()) {width = 0}
  }
  return width > 0
}

/** Keep the original text slots, including empty ones, so a hit still points to the same UTF-16 offset. */
export function readableReply(message: AssistantMessage, notice?: string, streaming = false): AssistantMessage {
  let state = initial
  let offset = 0
  // A disambiguated prefix belongs to the slot that released it until message_end.
  // A snapshot must use that same slot or the next text_end will duplicate it.
  const live = streaming ? [...message.content] : undefined
  for (const [index, part] of message.content.entries()) {
    if (part.type !== 'text') {continue}
    const { held } = state
    state = advance({ ...state, head: true }, part.text)
    if (live) {live[index] = { ...part, text: visible(held, part.text, state) }}
    if (hidden(state)) {break}
    offset += part.text.length
  }
  if (live && !hidden(state)) {return { ...message, content: live }}
  const pending = state.prefixes[0]
  const settled = message.stopReason === 'stop' || message.stopReason === 'length'
  let fallback = notice && settled && !message.errorMessage && !message.content.some(part => part.type === 'toolCall') ? notice : undefined
  if (!pending && (!fallback || message.content.some(part => part.type === 'text' && part.text.trim()))) {return message}
  const limit = hidden(state) ? offset + state.end : offset - (pending ?? 0)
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
  if (pending === 3 && insideFence(answer)) {return message}
  if (answer) {fallback = undefined}
  remaining = answer.length
  const content = (live ?? message.content).map(part => {
    if (part.type !== 'text') {return part}
    const text = fallback ?? part.text.slice(0, remaining)
    fallback = undefined
    remaining = Math.max(0, remaining - part.text.length)
    return { ...part, text }
  })
  if (fallback) {content.push({ type: 'text', text: fallback })}
  return { ...message, content }
}

export type ReplyNotice = (message?: AssistantMessage) => string

export function emptyAnswer(message: AssistantMessage) {
  return message.interactiveReply === false && !message.content.some(part => part.type === 'text' && part.text.trim())
}

export function readableStreaming(view: SessionView) {
  return view.streaming && (interactiveIntent(view.streaming) ?? interactiveTurn(view.messages, view.messages.length)) ? readableReply(view.streaming, undefined, true) : view.streaming
}

export type ReplyProjection = { interactive?: boolean; readableText?: string }

/** Decide each delta once, before insertion in the replay ring. No reader, language or prior transcript is retained. */
export class ReplyStream {
  #interactive = false
  #firstReply: boolean | undefined
  #before = initial
  #current = initial
  #index = -1

  // A start or end replaces this slot, including any text Pi already sent in message_start.
  #startSlot(index: number) {
    if (index !== this.#index) {
      this.#before = index === 0 ? initial : { ...this.#current, head: true }
      this.#index = index
    }
    this.#current = this.#before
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
        this.#interactive = interactiveIntent(record.message) ?? this.#interactive
        this.#firstReply ??= this.#interactive
        if (!this.#interactive) {break}
        this.#current = initial
        this.#index = -1
        for (const [index, part] of record.message.content.entries()) {
          if (part.type === 'text') {this.#startSlot(index); this.#delta(part.text)}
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
        if (event.type === 'text_start' || event.type === 'text_end') {this.#startSlot(event.contentIndex)}
        if (event.type === 'text_end') {return this.#delta(event.content)}
        if (event.type === 'text_delta') {
          if (event.contentIndex !== this.#index) {this.#startSlot(event.contentIndex)}
          return this.#delta(event.delta)
        }
        break
      }
      default: break
    }
  }

  #delta(text: string): ReplyProjection | undefined {
    if (hidden(this.#current)) {return { readableText: '' }}
    const { held } = this.#current
    this.#current = advance(this.#current, text)
    if (!held && this.#current.end === text.length) {return}
    return { readableText: visible(held, text, this.#current) }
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
