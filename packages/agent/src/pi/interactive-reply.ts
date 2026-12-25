import type { SessionRecord } from '@bangent/protocol'
import type { ExtensionFactory } from '@earendil-works/pi-coding-agent'
import { validViewProgram } from './view-program'

const close = '⟪/view⟫'

const guide = `Answer normally in the user's language. Use Markdown alone for facts, prose, translation, code or examples, or whenever a local edit would not help. If the reader would benefit from adjusting the result, optionally append ONE local view after your complete standalone answer. The view replaces the answer, so include the same facts and starting values once. Edits are local, not actions, instructions or permissions.
Use this OpenUI Lang 1.0 subset only: root = Col([names]) listing distinct lowercase ASCII row names. Then literal $name = "value" defaults, then name = component rows in order, one assignment per line. Components: Title("label"), Text("text"), Input($name, "label", "text"). Bind each default once. Short nonempty double-quoted strings without escapes. No expressions, URLs, markup, actions or tools for rendering. Max 24 rows, 160 characters per string, 512 per line, 8192 total.
Only for this view: put its program between these two exact lines without fences, at the end:`

/** One boundary per Pi run, shared by the final message hook and the pre-replay stream filter. */
export class InteractiveReply {
  #marker = ''
  #slot = -1
  #before: string | undefined = ''
  #pending: string | undefined = ''

  readonly factory: ExtensionFactory = pi => {
    pi.on('before_agent_start', event => {
      this.#marker = ''
      if (event.messageType !== 'user') {return}
      this.#marker = `⟪${crypto.randomUUID()}:view⟫`
      return { systemPrompt: `${event.systemPrompt}\n\n${guide}\n${this.#marker}\n${close}` }
    })
    pi.on('context', ({ messages }) => {
      // Pi supplies a clone here; keep the original message in the session, not the provider context.
      for (const message of messages) {
        if (message.role === 'assistant' && 'bangentView' in message) {Reflect.deleteProperty(message, 'bangentView')}
      }
    })
    pi.on('message_end', ({ message }) => {
      if (!this.#marker || message.role !== 'assistant') {return}
      const text = message.content.filter(part => part.type === 'text').map(part => part.text).join('')
      const at = text.indexOf(this.#marker)
      const cut = at < 0 ? this.#partial(text) : at
      if (cut === text.length) {return}
      const body = text.slice(0, cut).trimEnd()
      let remaining = body.length
      const content = message.content.map(part => {
        if (part.type !== 'text') {return part}
        const visible = part.text.slice(0, remaining)
        remaining -= visible.length
        return { ...part, text: visible }
      })
      const suffix = text.slice(at + this.#marker.length).trimEnd().replaceAll('\r\n', '\n')
      const program = suffix.slice(1, -close.length - 1)
      const valid = at > 0 && text[at - 1] === '\n' && body.trim() && message.stopReason === 'stop' &&
        suffix.startsWith('\n') && suffix.endsWith(`\n${close}`) && validViewProgram(program)
      return { message: { ...message, content, ...(valid && { bangentView: { version: 2, program } }) } }
    })
  }

  #partial(text: string) {
    const tail = text.lastIndexOf('⟪')
    return tail >= 0 && this.#marker.startsWith(text.slice(tail)) ? tail : text.length
  }

  // Pi replaces the current text slot at text_end. Restart it with the previous slot's held prefix.
  #visible(index: number, chunk: string, replace: boolean) {
    if (this.#slot !== index) {
      this.#slot = index
      this.#before = this.#pending
    }
    if (replace) {this.#pending = this.#before}
    if (this.#pending === undefined) {return ''}
    const text = this.#pending + chunk
    const at = text.indexOf(this.#marker)
    const cut = at < 0 ? this.#partial(text) : at
    this.#pending = at < 0 ? text.slice(cut) : undefined
    return text.slice(0, cut)
  }

  project(record: SessionRecord): SessionRecord {
    if (!this.#marker) {return record}
    if (record.type === 'message_start' && record.message.role === 'assistant') {
      this.#slot = -1
      this.#pending = ''
      const content = record.message.content.map((part, index) => part.type === 'text' ? { ...part, text: this.#visible(index, part.text, true) } : part)
      return { ...record, message: { ...record.message, content } }
    }
    if (record.type === 'message_update') {
      const event = record.assistantMessageEvent
      if (event.type === 'text_start') {this.#visible(event.contentIndex, '', true)}
      if (event.type === 'text_delta') {return { ...record, assistantMessageEvent: { ...event, delta: this.#visible(event.contentIndex, event.delta, false) } }}
      if (event.type === 'text_end') {return { ...record, assistantMessageEvent: { ...event, content: this.#visible(event.contentIndex, event.content, true) } }}
    }
    return record
  }
}
