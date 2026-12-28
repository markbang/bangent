import { getCurrentTools } from '@earendil-works/pi-ai'
import type { AssistantMessage, Tool, ToolCall } from '@earendil-works/pi-ai'
import type { AgentSessionEvent, ContextWithSystemEvent } from '@earendil-works/pi-coding-agent'
import { viewLanguage } from '@bangent/protocol'

const reply: Tool = {
  name: 'bangent_reply',
  description: `Deliver the entire final reply in this call alone. Do not write accompanying text or call another tool. Never claim a control is visible, submitted or saved.
view: text is a standalone answer for readers without controls. Put the local view program ONLY in program, never in text. For multiple entries start with an empty Collection, for example:
root = Col([editor])
$entries = []
editor = Collection($entries, "Entries")
replace: text explains the suggestion. program is only Replace("exact field label", "new value").
source: only when asked for the program as code. Put the complete literal answer in text and omit program.
${viewLanguage}`,
  parameters: {
    type: 'object', additionalProperties: false, required: ['kind', 'text'],
    properties: {
      kind: { type: 'string', enum: ['view', 'replace', 'source'] },
      text: { type: 'string' },
      program: { type: 'string', description: 'Required for view and replace. No fences or delimiters.' },
    },
  },
}

export function privateCall(name: string) {
  return !name || name === reply.name
}

/** The SDK's partial is mutable. Classify each argument fragment before serializing or buffering it. */
export function privateUpdate(event: AgentSessionEvent) {
  if (event.type !== 'message_update') {return false}
  const update = event.assistantMessageEvent
  if (update.type === 'toolcall_end') {return privateCall(update.toolCall.name)}
  if (update.type !== 'toolcall_start' && update.type !== 'toolcall_delta') {return false}
  const call = update.partial.content[update.contentIndex]
  return call?.type !== 'toolCall' || privateCall(call.name)
}

type Delivery = { kind: 'source'; text: string } | { kind: 'view' | 'replace'; text: string; program: string }

function decode(call: ToolCall): Delivery | undefined {
  if (!call.id || call.namespace || call.argumentsError) {return}
  const { kind, text, program } = call.arguments
  const count = Object.keys(call.arguments).length
  if (typeof text !== 'string' || !text.trim()) {return}
  if (kind === 'source' && count === 2) {return { kind, text }}
  if ((kind === 'view' || kind === 'replace') && count === 3 && typeof program === 'string') {
    return { kind, text, program }
  }
}

/** A declaration on Pi's cloned provider context, never an executable tool (including in codemode). */
export class ReplyDelivery {
  #offered = false
  #completed?: ToolCall

  offer({ messages }: ContextWithSystemEvent, allowed: boolean) {
    this.#offered = false
    this.#completed = undefined
    const first = messages[0]
    if (!allowed || first?.role !== 'system' || getCurrentTools(messages).some(tool => tool.name === reply.name)) {return}
    first.toolsAdded = [...first.toolsAdded ?? [], reply]
    this.#offered = true
  }

  complete(call: ToolCall) {
    if (this.#completed) {this.#offered = false}
    this.#completed = call
  }

  // Pi awaits message_end and replaces the message in place before collecting calls for execution.
  take(message: AssistantMessage) {
    const completed = this.#completed
    const offered = this.#offered
    this.#completed = undefined
    this.#offered = false
    const calls = message.content.filter(part => part.type === 'toolCall')
    if (!calls.some(call => call.name === reply.name) && completed?.name !== reply.name) {return}
    if (offered && calls.length === 1 && calls[0] === completed && message.stopReason === 'toolUse' &&
      !message.content.some(part => part.type === 'text' && part.text.trim())) {return decode(completed) ?? null}
    return null
  }
}
