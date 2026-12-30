import type { ReplyOutcome } from './outcome'

export const provider = 'cohub'
export const model = 'gpt-6.3-astra'
export const route = `${provider}/${model}`
export const path = '/v1/chat/completions'
export const maxBytes = 1_048_576

export class Rejected extends Error {
  #category = this.message
  static reason(error: unknown, fallback: string) {
    return typeof error === 'object' && error !== null && #category in error ? error.#category : fallback
  }
}
export function requireThat(ok: boolean, reason: string): asserts ok {
  if (!ok) {throw new Rejected(reason)}
}

type Json = null | string | boolean | number | Array<Json> | ObjectValue
type ObjectValue = { [field: string]: Json }
export function object(value: unknown): value is ObjectValue {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
const only = (obj: ObjectValue, keys: Array<string>) => Object.keys(obj).every(key => keys.includes(key))

export type Message = { role: 'user' | 'assistant' | 'system'; content: string | Array<{ type: 'text'; text: string }> }
export type Input = { provider: string; model: string; messages: Array<Message> }

function plain(message: unknown): message is Message {
  if (!object(message) || !only(message, ['role', 'content'])) {return false}
  const { role, content } = message
  if (role !== 'system' && role !== 'assistant' && role !== 'user') {return false}
  return typeof content === 'string' ? content.length > 0 : Array.isArray(content) && content.length > 0 &&
    content.every(b => object(b) && only(b, ['type', 'text']) && b.type === 'text' && typeof b.text === 'string')
}

export function inputOf(body: unknown) {
  requireThat(object(body) && body.model === model && body.stream === true, 'request-route')
  requireThat(only(body, ['model', 'stream', 'messages', 'tools', 'store', 'stream_options', 'max_completion_tokens', 'max_tokens', 'temperature']) &&
    (body.store === undefined || body.store === false) &&
    (body.stream_options === undefined || (object(body.stream_options) && only(body.stream_options, ['include_usage']) && body.stream_options.include_usage === true)) &&
    [body.max_tokens, body.max_completion_tokens, body.temperature].every(option => option === undefined || Number.isFinite(option)), 'request-options')
  const { messages, tools = [] } = body
  requireThat(Array.isArray(tools) && tools.every(t => object(t) && t.type === 'function' && object(t.function)), 'tool-declarations')
  requireThat(Array.isArray(messages) && messages.every(plain) && messages.at(-1)?.role === 'user', 'request-messages')
  return { input: { provider, model, messages }, tools: tools.length }
}

type Event = (name: string, details?: Record<string, string | number | boolean>) => void
export type Completion = AsyncGenerator<unknown, unknown>

function finalMessage(result: ObjectValue, id: string, text: string) {
  const { message, contextFallbacks } = result
  requireThat(result.completionId === id && (result.usage === null || object(result.usage)) &&
    (contextFallbacks === undefined || (Array.isArray(contextFallbacks) && !contextFallbacks.length)) &&
    typeof message === 'object' && message !== null && !Array.isArray(message) && message.role === 'assistant' &&
    !message.errorMessage && Array.isArray(message.content), 'final-message')
  let joined = ''
  for (const block of message.content) {
    requireThat(object(block), 'final-block')
    if (block.type === 'thinking' && typeof block.thinking === 'string') {continue}
    requireThat(block.type === 'text' && typeof block.text === 'string', 'final-block')
    joined += block.text
  }
  requireThat(!!text.trim() && joined === text, 'delta-mismatch')
  requireThat(message.stopReason === 'stop', 'finish')
}

// Consume the generator return too: a done event alone is not proof of a successful stream.
export async function forward(source: Completion, signal: AbortSignal, ids: Set<string>, event: Event, write: (line: string) => void,
  probe?: (text: string) => ReplyOutcome) {
  let id = '', text = '', deltas = 0
  let finished = false
  const created = Math.floor(Date.now() / 1000)
  function chunk(delta: { role?: string; content?: string }, reason: string | null = null) {
    const data = { id, created, model, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: reason }] }
    write(`data: ${JSON.stringify(data)}\n\n`)
  }
  for (;;) {
    signal.throwIfAborted()
    const { done, value } = await source.next()
    signal.throwIfAborted()
    requireThat(object(value), 'event')
    if (done || value.type === 'meta') {
      requireThat(value.provider === provider && value.model === model && value.systemPromptPath === null, 'model-drift')
      if (done) {
        requireThat(finished && value.type === undefined, 'incomplete')
        finalMessage(value, id, text)
        event('matched', { deltas, chars: text.length, sha256: Bun.SHA256.hash(text, 'hex') })
        chunk({}, 'stop')
        write('data: [DONE]\n\n')
        return probe?.(text)
      }
      requireThat(!id && typeof value.completionId === 'string' && !!value.completionId && !ids.has(value.completionId), 'meta')
      id = value.completionId
      ids.add(id)
      event('meta', { idHash: Bun.SHA256.hash(id, 'hex'), model, provider })
      continue
    }
    requireThat(!!id && !finished, 'event-order')
    if (value.type === 'thinking_delta' && typeof value.text === 'string') {continue}
    if (value.type === 'usage' && object(value.usage)) {continue}
    if (value.type === 'done') {
      finalMessage(value, id, text)
      finished = true
      continue
    }
    requireThat(value.type === 'delta' && typeof value.text === 'string' && text.length + value.text.length <= maxBytes, 'delta')
    if (!deltas++) {event('first-delta')}
    text += value.text
    chunk({ ...(deltas === 1 && { role: 'assistant' }), content: value.text })
  }
}
