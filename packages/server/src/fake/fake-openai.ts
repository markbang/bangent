/** A deterministic OpenAI-compatible model on 127.0.0.1: the model of `BANGENT_PROVIDER=fake`, and of the tests. No key, no network. */

type Json = Record<string, unknown>

/** Receives what the provider was sent (`provider`) and when a client closed a request (`harness`). */
export interface ProviderLog {
  add(dir: 'provider' | 'harness', raw: unknown): void
}

type Message = { role: string; content?: unknown; tool_call_id?: string; tool_calls?: { function: { name: string; arguments: string } }[] }

const textOf = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((part) => (part && typeof part === 'object' && 'text' in part ? String(part.text) : '')).join('')
      : ''

/**
 * Replies are chosen from the newest message:
 *   tool result            -> text "Tool said: <result>", stop
 *   [[bash: CMD]]          -> text then one `bash` tool call with CMD
 *   [[read: PATH]]         -> text then one `read` tool call
 *   [[edit: PATH|OLD|NEW]] -> text then one `edit` tool call
 *   [[write: PATH|TEXT]]   -> text then one `write` tool call
 *   [[http:N]]             -> HTTP N error body
 *   [[slow]]               -> 60 text deltas, 100 ms apart
 *   [[echo]]               -> the prompt itself, without the marker, as the reply
 *   anything else          -> text "ack: <prompt>", stop
 */
export class FakeProvider {
  private server?: ReturnType<typeof Bun.serve>
  private timeline?: ProviderLog
  private replies = 0

  start() {
    this.server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: (request) => this.handle(request) })
    return `http://127.0.0.1:${this.server.port}/v1`
  }
  attach(timeline: ProviderLog) {
    this.timeline = timeline
  }
  stop() {
    this.server?.stop(true)
  }

  private async handle(request: Request) {
    const body = (await request.json()) as { model: string; messages: Message[]; tools?: { function: { name: string } }[] }
    const reply = ++this.replies
    this.timeline?.add('provider', {
      reply,
      path: new URL(request.url).pathname,
      model: body.model,
      system: body.messages
        .filter((message) => message.role === 'system' || message.role === 'developer')
        .map((message) => textOf(message.content))
        .join('\n'),
      tools: (body.tools ?? []).map((tool) => tool.function.name),
      messages: body.messages
        .filter((message) => message.role !== 'system')
        .map((message) => ({
          role: message.role,
          text: textOf(message.content).slice(0, 200),
          ...(message.tool_call_id ? { tool_call_id: message.tool_call_id } : {}),
          ...(message.tool_calls ? { tool_calls: message.tool_calls.map((call) => `${call.function.name} ${call.function.arguments}`) } : {}),
        })),
    })
    request.signal.addEventListener('abort', () => this.timeline?.add('harness', { provider: `reply ${reply}: client closed the request` }))

    const last = body.messages.at(-1)!
    const text = textOf(last.content)
    const http = /\[\[http:(\d{3})\]\]/.exec(text)
    if (last.role !== 'tool' && http) {
      const status = Number(http[1])
      return Response.json({ error: { message: `fake provider forced HTTP ${status}`, type: 'fake_error' } }, { status })
    }
    const bash = /\[\[bash: (.+?)\]\]/.exec(text)
    const write = /\[\[write: (.+?)\|(.+?)\]\]/.exec(text)
    const read = /\[\[read: (.+?)\]\]/.exec(text)
    const edit = /\[\[edit: (.+?)\|(.*?)\|(.*?)\]\]/.exec(text)
    if (last.role === 'tool') return this.sse(reply, [`Tool said: ${text.trim()}`])
    const platform = /^\[\[bangent: (.+)\]\]$/.exec(text)
    if (platform) return this.sse(reply, [], { name: 'bangent', arguments: platform[1]! })
    if (edit) return this.sse(reply, ['Editing ', 'the file.'], { name: 'edit', arguments: JSON.stringify({ path: edit[1], edits: [{ oldText: edit[2], newText: edit[3] }] }) })
    if (read) return this.sse(reply, ['Reading ', 'the file.'], { name: 'read', arguments: JSON.stringify({ path: read[1] }) })
    if (bash) return this.sse(reply, ['Running ', 'the command.'], { name: 'bash', arguments: JSON.stringify({ command: bash[1] }) })
    if (write) return this.sse(reply, ['Writing ', 'the file.'], { name: 'write', arguments: JSON.stringify({ path: write[1], content: write[2] }) })
    if (text.includes('[[echo]]')) return this.sse(reply, [text.replace('[[echo]]', '').trim()])
    if (text.includes('[[slow]]')) return this.sse(reply, Array.from({ length: 60 }, (_, i) => `w${i} `), undefined, 100)
    return this.sse(reply, ['ack: ', text.slice(0, 60)])
  }

  private sse(reply: number, deltas: string[], toolCall?: { name: string; arguments: string }, delayMs = 0) {
    const id = `fake-reply-${reply}`
    const base = { id, object: 'chat.completion.chunk', created: 0, model: 'fake-1' }
    const chunks: Json[] = deltas.map((delta, i) => ({ ...base, choices: [{ index: 0, delta: i === 0 ? { role: 'assistant', content: delta } : { content: delta }, finish_reason: null }] }))
    if (toolCall) {
      chunks.push({ ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: `call_${reply}`, type: 'function', function: { name: toolCall.name, arguments: '' } }] }, finish_reason: null }] })
      chunks.push({ ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: toolCall.arguments } }] }, finish_reason: null }] })
    }
    chunks.push({ ...base, choices: [{ index: 0, delta: {}, finish_reason: toolCall ? 'tool_calls' : 'stop' }] })
    chunks.push({ ...base, choices: [], usage: { prompt_tokens: 10, completion_tokens: deltas.length, total_tokens: 10 + deltas.length } })
    const encoder = new TextEncoder()
    let index = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const stream = new ReadableStream<Uint8Array>({
      pull: (controller) =>
        new Promise<void>((done) => {
          timer = setTimeout(() => {
            if (index < chunks.length) controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunks[index++])}\n\n`))
            else {
              controller.enqueue(encoder.encode('data: [DONE]\n\n'))
              controller.close()
            }
            done()
          }, delayMs)
        }),
      cancel: () => clearTimeout(timer),
    })
    return new Response(stream, { headers: { 'content-type': 'text/event-stream' } })
  }
}
