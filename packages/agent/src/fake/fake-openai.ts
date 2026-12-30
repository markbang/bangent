import type { JsonObject } from '@bangent/protocol'

/** A deterministic OpenAI-compatible model on 127.0.0.1: the model of `BANGENT_PROVIDER=fake`, and of the tests. No key, no network. */

/** Receives what the provider was sent (`provider`) and when a client closed a request (`harness`). */
export interface ProviderLog {
  add(dir: 'provider' | 'harness', raw: unknown): void
}

type Message = { role: string; content?: unknown; tool_call_id?: string; tool_calls?: Array<{ function: { name: string; arguments: string } }> }

type Tool = { function: { name: string } }
type Completion = { model: string; messages: Array<Message>; tools?: Array<Tool> }
type LoggedMessage = { role: string; text: string; tool_call_id?: string; tool_calls?: Array<string> }

const isTool = (value: unknown): value is Tool =>
  typeof value === 'object' && value !== null && 'function' in value && typeof value.function === 'object' && value.function !== null && 'name' in value.function && typeof value.function.name === 'string'

const isMessage = (value: unknown): value is Message =>
  typeof value === 'object' && value !== null && 'role' in value && typeof value.role === 'string' &&
  (!('tool_call_id' in value) || typeof value.tool_call_id === 'string') &&
  (!('tool_calls' in value) || (Array.isArray(value.tool_calls) && value.tool_calls.every((call: unknown) => isTool(call) && 'arguments' in call.function && typeof call.function.arguments === 'string')))

const isCompletion = (value: unknown): value is Completion =>
  typeof value === 'object' && value !== null && 'model' in value && typeof value.model === 'string' &&
  'messages' in value && Array.isArray(value.messages) && value.messages.every(isMessage) &&
  (!('tools' in value) || (Array.isArray(value.tools) && value.tools.every(isTool)))

const textOf = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((part: unknown) => (part && typeof part === 'object' && 'text' in part ? String(part.text) : '')).join('')
      : ''

/** A bilingual fake task. All four details must come from this request, not the question or a previous fixture. */
function checkInNotice(messages: Array<Message>, question: string) {
  const zh = question === '书展签到地点和时间是什么？按惯例写一条通知，附上携带物品；不清楚的写待定。'
  if (!zh && question !== 'What are the book fair check-in venue and time? Write our usual notice with what to bring. Mark unknowns TBD.') {return}
  const lines = messages.filter(message => message.role === 'user').flatMap(message => textOf(message.content).split('\n'))
  const automatic = lines.find(line => line.startsWith('Automatic project memory (')) ?? ''
  const defaults = lines.find(line => line.startsWith('Confirmed project defaults: ')) ?? ''
  const brief = lines.find(line => line.startsWith('Reviewed project brief: '))?.slice('Reviewed project brief: '.length) ?? ''
  if (zh) {
    const title = /通知请以“([^”]+)”开头/.exec(defaults)?.[1]
    const venue = /书展签到地点：([^"。\\]+)/.exec(automatic)?.[1] ?? '待定'
    const time = /书展签到时间：(\d\d:\d\d)/.exec(automatic)?.[1] ?? '待定'
    return `${title ? `${title}｜` : ''}签到地点：${venue}，时间：${time}。${brief}`
  }
  const title = /Start notices with “([^”]+)”/.exec(defaults)?.[1]
  const venue = /Book fair check-in venue: ([^".\\]+)/.exec(automatic)?.[1] ?? 'TBD'
  const time = /Book fair check-in time: (\d\d:\d\d)/.exec(automatic)?.[1] ?? 'TBD'
  return `${title ? `${title} — ` : ''}Check-in: ${venue}, ${time}. ${brief}`.trim()
}

/**
 * Replies are chosen from the newest message:
 *   tool result            -> text "Tool said: <result>", stop
 *   [[bash: CMD]]          -> text then one `bash` tool call with CMD
 *   [[read: PATH]]         -> text then one `read` tool call
 *   [[edit: PATH|OLD|NEW]] -> text then one `edit` tool call
 *   [[write: PATH|TEXT]]   -> text then one `write` tool call
 *   [[http:N]]             -> HTTP N error body
 *   [[slow]]               -> 60 text deltas, 100 ms apart
 *   [[slow-start]]         -> 3 s before the first delta, then a second line and the same 100 ms cadence
 *   [[delivery]]           -> one native final reply from a JSON fixture
 *   [[echo]]               -> the prompt itself, without the marker, as the reply
 *   [[stream-echo]]        -> the same, one line at a time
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
    void this.server?.stop(true)
  }

  private async handle(request: Request) {
    const body: unknown = await request.json()
    if (!isCompletion(body)) { return new Response('Invalid completion request.', { status: 400 }) }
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
        .map((message) => {
          const entry: LoggedMessage = { role: message.role, text: textOf(message.content).slice(0, 200) }
          if (message.tool_call_id) { entry.tool_call_id = message.tool_call_id }
          if (message.tool_calls) { entry.tool_calls = message.tool_calls.map((call) => `${call.function.name} ${call.function.arguments}`) }
          return entry
        }),
    })
    request.signal.addEventListener('abort', () => this.timeline?.add('harness', { provider: `reply ${reply}: client closed the request` }))

    const last = body.messages.at(-1)
    if (!last) { return new Response('Expected at least one message.', { status: 400 }) }
    const scripted = 'fakeReply' in body && body.fakeReply && typeof body.fakeReply === 'object' ? body.fakeReply : undefined
    if (scripted && 'text' in scripted && typeof scripted.text === 'string') {
      const error = 'error' in scripted && scripted.error === true
      const thinking = 'thinking' in scripted && typeof scripted.thinking === 'string' ? scripted.thinking : ''
      return this.sse(reply, Array.from(scripted.text), undefined, 0, 0, { error, thinking })
    }
    const text = scripted && 'delivery' in scripted ? `[[delivery]]${JSON.stringify(scripted)}` : textOf(last.content)
    const system = textOf(body.messages[0]?.content)
    if (system.includes('rollout_summary') && text.includes('"rendered_conversation":')) {
      const decision = /\[\[decision: (.+?)\]\]/.exec(text)?.[1] ?? ''
      return this.sse(reply, [JSON.stringify({ rollout_summary: decision, rollout_slug: decision ? 'decision' : '' })])
    }
    if (system.includes('memory_summary') && text.startsWith('{"memory_version":2,')) {
      const fact = /Decision: ([^\\"]+)/.exec(text)?.[1] ?? ''
      return this.sse(reply, [JSON.stringify({ memory_summary: `v1\n## User Profile\n## User preferences\n## General Tips\n## What's in Memory\n${fact}` })])
    }
    if (last.role === 'user' && 'fakeToolCall' in body) {
      const call = body.fakeToolCall
      if (!call || typeof call !== 'object' || !('name' in call) || !('arguments' in call) ||
        (call.name !== 'project_default' && call.name !== 'follow_up')) {return new Response('Invalid confirmation fixture.', { status: 400 })}
      return this.sse(reply, [], { name: call.name, arguments: JSON.stringify(call.arguments) })
    }
    if (text.startsWith('[[decision: ')) {return this.sse(reply, ['OK'])}
    const notice = last.role === 'user' && checkInNotice(body.messages, text)
    if (notice) {return this.sse(reply, [notice])}
    if ((last.role === 'user' || scripted) && text.startsWith('[[delivery]]')) {
      const name = 'bangent_reply'
      if (!body.tools?.some(tool => tool.function.name === name)) {return new Response('Missing final reply capability.', { status: 400 })}
      let fixture: unknown
      try {fixture = JSON.parse(text.slice('[[delivery]]'.length))} catch {return new Response('Invalid delivery JSON.', { status: 400 })}
      if (!fixture || typeof fixture !== 'object' || !('delivery' in fixture)) {return new Response('Invalid delivery fixture.', { status: 400 })}
      const slow = 'stream' in fixture && fixture.stream === true
      const fault = 'fault' in fixture && typeof fixture.fault === 'string' ? fixture.fault : undefined
      const preamble = 'preamble' in fixture && typeof fixture.preamble === 'string' ? Array.from(fixture.preamble) : []
      const postscript = 'postscript' in fixture && typeof fixture.postscript === 'string' ? fixture.postscript : undefined
      return this.sse(reply, preamble, { name, arguments: JSON.stringify(fixture.delivery), fault, postscript }, slow ? 150 : 0)
    }
    const http = /\[\[http:(\d{3})\]\]/.exec(text)
    if (last.role !== 'tool' && http) {
      const status = Number(http[1])
      return Response.json({ error: { message: `fake provider forced HTTP ${status}`, type: 'fake_error' } }, { status })
    }
    const bash = /\[\[bash: (.+?)\]\]/.exec(text)
    const write = /\[\[write: (.+?)\|(.+?)\]\]/.exec(text)
    const read = /\[\[read: (.+?)\]\]/.exec(text)
    const edit = /\[\[edit: (.+?)\|(.*?)\|(.*?)\]\]/.exec(text)
    if (last.role === 'tool') {return this.sse(reply, [`Tool said: ${text.trim()}`])}
    const preference = /^\[\[project_default: (.+)\]\]$/.exec(text)
    if (preference) {return this.sse(reply, [], { name: 'project_default', arguments: preference[1] })}
    const followUp = /^\[\[follow_up: (.+)\]\]$/.exec(text)
    if (followUp) {return this.sse(reply, [], { name: 'follow_up', arguments: followUp[1] })}
    const platform = /^\[\[bangent: (.+)\]\]$/.exec(text)
    if (platform) {return this.sse(reply, [], { name: 'bangent', arguments: platform[1] })}
    if (edit) {return this.sse(reply, ['Editing ', 'the file.'], { name: 'edit', arguments: JSON.stringify({ path: edit[1], edits: [{ oldText: edit[2], newText: edit[3] }] }) })}
    if (read) {return this.sse(reply, ['Reading ', 'the file.'], { name: 'read', arguments: JSON.stringify({ path: read[1] }) })}
    if (bash) {return this.sse(reply, ['Running ', 'the command.'], { name: 'bash', arguments: JSON.stringify({ command: bash[1] }) })}
    if (write) {return this.sse(reply, ['Writing ', 'the file.'], { name: 'write', arguments: JSON.stringify({ path: write[1], content: write[2] }) })}
    const weekly = /^\[\[weekly\]\]\s*(进度：.+)\n(风险：.+)$/.exec(text)
    if (weekly) {
      const context = body.messages.find(message => message.role === 'user' && textOf(message.content).startsWith('Project background ('))
      const riskFirst = /^Confirmed project defaults: .*"text":"周报先写风险"/m.test(textOf(context?.content))
      return this.sse(reply, [riskFirst ? `${weekly[2]}\n${weekly[1]}` : `${weekly[1]}\n${weekly[2]}`])
    }
    if (text.startsWith('[[recall]]')) {return this.sse(reply, [body.messages.filter(message => message.role === 'user').map(message => textOf(message.content)).join('\n')])}
    if (text.startsWith('[[stream-echo]]')) {
      const lines = text.slice('[[stream-echo]]'.length).trim().split(/(?<=\n)/, 100)
      return this.sse(reply, lines, undefined, 150)
    }
    if (text.includes('[[echo]]')) {return this.sse(reply, [text.replace('[[echo]]', '').trim()])}
    const slowStart = text.includes('[[slow-start]]')
    if (slowStart || text.includes('[[slow]]')) {
      const deltas = Array.from({ length: 60 }, (_, i) => `w${i} `)
      // A short first line stays private until the next line rules out a program introduction.
      if (slowStart) {deltas[0] = 'w0\n'}
      return this.sse(reply, deltas, undefined, 100, slowStart ? 3000 : 100)
    }
    return this.sse(reply, ['ack: ', text.slice(0, 60)])
  }

  private sse(reply: number, deltas: Array<string>, toolCall?: { name: string; arguments: string; fault?: string; postscript?: string }, delayMs = 0, firstDelayMs = delayMs, script?: { error: boolean; thinking: string }) {
    const id = `fake-reply-${reply}`
    const base = { id, object: 'chat.completion.chunk', created: 0, model: 'fake-1' }
    const chunks: Array<JsonObject> = Array.from(script?.thinking ?? '', reasoning_content => ({
      ...base, choices: [{ index: 0, delta: { reasoning_content }, finish_reason: null }],
    }))
    for (const [i, content] of deltas.entries()) {
      const delta: JsonObject = { content }
      if (i === 0) { delta.role = 'assistant' }
      chunks.push({ ...base, choices: [{ index: 0, delta, finish_reason: null }] })
    }
    if (toolCall) {
      chunks.push({ ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: `call_${reply}`, type: 'function', function: { name: toolCall.name, arguments: '' } }] }, finish_reason: null }] })
      const args = toolCall.fault === 'malformed' ? toolCall.arguments.slice(0, -1) : toolCall.arguments
      const width = delayMs ? Math.ceil(args.length / 12) : args.length
      for (let start = 0; start < args.length; start += width) {
        const delta = { tool_calls: [{ index: 0, function: { arguments: args.slice(start, start + width) } }] }
        chunks.push({ ...base, choices: [{ index: 0, delta, finish_reason: null }] })
      }
      for (const content of toolCall.postscript ?? '') {
        chunks.push({ ...base, choices: [{ index: 0, delta: { content }, finish_reason: null }] })
      }
      if (toolCall.fault === 'mixed' || toolCall.fault === 'duplicate') {
        const extra = toolCall.fault === 'mixed' ? { name: 'read', arguments: '{"path":"unrequested"}' } : { name: toolCall.name, arguments: args }
        const delta = { tool_calls: [{ index: 1, id: `extra_${reply}`, type: 'function', function: extra }] }
        chunks.push({ ...base, choices: [{ index: 0, delta, finish_reason: null }] })
      }
    }
    const finish = script?.error || toolCall?.fault === 'error' ? 'content_filter' : toolCall?.fault === 'length' ? 'length' : toolCall ? 'tool_calls' : 'stop'
    chunks.push({ ...base, choices: [{ index: 0, delta: {}, finish_reason: finish }] }, { ...base, choices: [], usage: { prompt_tokens: 10, completion_tokens: deltas.length, total_tokens: 10 + deltas.length } })
    const encoder = new TextEncoder()
    let index = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const stream = new ReadableStream<Uint8Array>({
      pull: (controller) =>
        new Promise<void>((done) => {
          timer = setTimeout(() => {
            if (index < chunks.length) {controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunks[index++])}\n\n`))}
            else {
              controller.enqueue(encoder.encode('data: [DONE]\n\n'))
              controller.close()
            }
            done()
          }, index === 0 ? firstDelayMs : delayMs)
        }),
      cancel: () => clearTimeout(timer),
    })
    return new Response(stream, { headers: { 'content-type': 'text/event-stream' } })
  }
}
