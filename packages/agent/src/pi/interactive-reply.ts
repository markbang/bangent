import { parseViewProgram, viewLanguage } from '@bangent/protocol'
import type { SessionRecord } from '@bangent/protocol'
import type { ExtensionFactory } from '@earendil-works/pi-coding-agent'

const close = '⟪/view⟫'

const guide = `Answer in the user's language. Use Markdown alone for simple facts, brief answers, translation, code, examples and anything that does not benefit from local adjustments. Keep requested code complete. If the reader would benefit from exploring alternatives, recalculating, checking items or revising parts, append ONE local view after your complete standalone answer. The view replaces the answer: include the same facts and starting values once. Compose the layout to fit the content. Give each editable fact its own descriptive label. Only include controls that change the result or make a useful revision the user can send. Edits are local, not actions, instructions or permissions.
${viewLanguage}
Only for this view: put its program between these two exact lines without fences, at the end:`

// Drop recognizable but stale or mistyped envelopes too; only the exact run marker authorizes a view.
const envelope = /⟪(?:[^⟪⟫\r\n]{0,64}:view|[0-9a-f]{8}-[0-9a-f-]{12,}|\/view)/i
function pendingStart(text: string) {
  const tail = text.lastIndexOf('⟪')
  return tail >= 0 && /^⟪[^⟪⟫\r\n]{0,69}$/.test(text.slice(tail)) ? tail : text.length
}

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
        if (message.role === 'assistant') {
          Reflect.deleteProperty(message, 'bangentView')
          Reflect.deleteProperty(message, 'interactiveReply')
        }
      }
    })
    pi.on('message_end', ({ message }) => {
      if (!this.#marker || message.role !== 'assistant') {return}
      const text = message.content.filter(part => part.type === 'text').map(part => part.text).join('')
      const plain = { interactiveReply: false, ...message }
      Reflect.deleteProperty(plain, 'bangentView')
      const at = text.search(envelope)
      const pending = pendingStart(text)
      const cut = at >= 0 ? at : pending < text.length && this.#marker.startsWith(text.slice(pending)) &&
        (text.length - pending > 1 || message.stopReason !== 'stop') ? pending : text.length
      if (cut === text.length) {return { message: plain }}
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
      const valid = at > 0 && text.startsWith(this.#marker, at) && text[at - 1] === '\n' && body.trim() && message.stopReason === 'stop' &&
        !content.some(part => part.type === 'toolCall') && suffix.startsWith('\n') && suffix.endsWith(`\n${close}`) && parseViewProgram(program)
      return { message: { ...plain, content, ...(valid && { bangentView: { version: 2, program } }) } }
    })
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
    const at = text.search(envelope)
    const cut = at < 0 ? pendingStart(text) : at
    this.#pending = at < 0 ? text.slice(cut) : undefined
    return text.slice(0, cut)
  }

  project(record: SessionRecord): SessionRecord {
    if (!this.#marker) {return record}
    if (record.type === 'message_start' && record.message.role === 'assistant') {
      this.#slot = -1
      this.#pending = ''
      const content = record.message.content.map((part, index) => part.type === 'text' ? { ...part, text: this.#visible(index, part.text, true) } : part)
      const { bangentView: _view, ...plain } = record.message
      return { ...record, message: { interactiveReply: false, ...plain, content } }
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
