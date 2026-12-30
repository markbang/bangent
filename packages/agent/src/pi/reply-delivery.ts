import { getCurrentTools } from '@earendil-works/pi-ai'
import type { AssistantMessage, AssistantMessageEvent, Tool, ToolCall } from '@earendil-works/pi-ai'
import type { AgentSessionEvent, ContextWithSystemEvent } from '@earendil-works/pi-coding-agent'
import { viewBasics } from '@bangent/protocol'

export const entryGuide = 'User entry only: honor task-specific forms, specified fields or a requested single passage (TextArea). Otherwise, even without a purpose or count, give one empty Collection ([]) inline in the first reply. Add/edit/delete/check and explicit send are built in; no extra fields or buttons. Offer plain text: one entry and check state per line.'
export const planDraft = 'Plan drafts: prefill a separate text field per revisable part with its proposed action, not just preferences. Give each field a unique, stable, neutral label identifying only its time slot or phase. Keep locations, actions and other changeable details in the value, never the label. For detail use TextArea($field, "label").'
export const replacementSyntax = 'Replace("exact label", value) with a different JSON scalar of the same type; quote only strings.'

const reply: Tool = {
  name: 'bangent_reply',
  description: `Final call alone instead of the text envelope: no accompanying prose, other tools or markers. Never claim controls are visible, submitted or saved.
view/replace: standalone=true; text is the independent Markdown answer without fences or program.
view: complete program per system grammar.
${entryGuide}
${planDraft}
Basic forms:
${viewBasics}
replace: explain the suggestion in text. program is only ${replacementSyntax}
source: only for requested code. Put the complete literal answer in text; omit program and standalone.`,
  parameters: {
    type: 'object', additionalProperties: false, required: ['kind', 'text'],
    properties: {
      kind: { type: 'string', enum: ['view', 'replace', 'source'] },
      text: { type: 'string' },
      standalone: { type: 'boolean', description: 'Set true for view and replace when text is an independent answer to publish even if the program fails.' },
      program: { type: 'string', description: 'Required for view and replace. No fences or delimiters.' },
    },
  },
}

type Delivery = { kind: 'source'; text: string } | { kind: 'view' | 'replace'; text: string; program: string; standalone: boolean }

function decode(call: ToolCall): Delivery | undefined {
  if (!call.id || call.namespace || call.argumentsError || !call.arguments) {return}
  const { kind, text, program, standalone } = call.arguments
  const count = Object.keys(call.arguments).length
  if (typeof text !== 'string' || !text.trim()) {return}
  if (kind === 'source' && count === 2) {return { kind, text }}
  const valid = standalone === undefined ? count === 3 : typeof standalone === 'boolean' && count === 4
  if ((kind === 'view' || kind === 'replace') && valid && typeof program === 'string') {
    return { kind, text, program, standalone: standalone === true }
  }
}

type DeclarationSlots = {
  input?: unknown; type?: unknown; parameters?: unknown
  config?: unknown; toolConfig?: unknown; context?: unknown; messages?: unknown; role?: unknown; toolsAdded?: unknown
  tools?: unknown; functionDeclarations?: unknown; function?: unknown; toolSpec?: unknown; name?: unknown; description?: unknown
}

function object(value: unknown): value is DeclarationSlots {
  return typeof value === 'object' && value !== null
}

// Only inspect the adapters' declaration slots. Text, history and tool results cannot attest a request.
function declared(payload: unknown): boolean | 'responses' {
  if (!object(payload)) {return false}
  const options = object(payload.config) ? payload.config : object(payload.toolConfig) ? payload.toolConfig : payload
  const head: unknown = object(payload.context) && Array.isArray(payload.context.messages) ? payload.context.messages[0] : undefined
  const tools = object(head) && head.role === 'system' ? head.toolsAdded : options.tools
  const names = (Array.isArray(tools) ? tools : []).flatMap((tool: unknown): Array<unknown> => {
    if (!object(tool)) {return []}
    return Array.isArray(tool.functionDeclarations) ? tool.functionDeclarations : [tool.function ?? tool.toolSpec ?? tool]
  }).filter(tool => object(tool) && tool.name === reply.name)
  // Pi puts the initial Responses declarations first. Later batches can redefine tools, never authorize this reply.
  let additional = false
  if (Array.isArray(payload.input)) {
    for (const [index, item] of payload.input.entries()) {
      if (!object(item) || item.type !== 'additional_tools' || !Array.isArray(item.tools)) {continue}
      for (const tool of item.tools) {
        if (!object(tool) || tool.name !== reply.name) {continue}
        if (index !== 0 || item.role !== 'developer' || tool.type !== 'function' || !Bun.deepEquals(tool.parameters, reply.parameters)) {return false}
        names.push(tool)
        additional = true
      }
    }
  }
  if (names.length !== 1 || !object(names[0]) || names[0].description !== reply.description) {return false}
  return additional ? 'responses' : true
}

/** A declaration on Pi's cloned provider context, never an executable tool (including in codemode). */
export class ReplyDelivery {
  #collision = false
  #run?: AbortSignal
  #sent: boolean | 'responses' = false
  #started = false
  #completed?: ToolCall

  offer({ messages }: ContextWithSystemEvent, run: AbortSignal | undefined) {
    this.#run = undefined
    this.#sent = false
    this.#started = false
    this.#completed = undefined
    this.#collision = getCurrentTools(messages).some(tool => tool.name === reply.name)
    const first = messages[0]
    if (!run || first?.role !== 'system' || this.#collision) {return}
    first.toolsAdded = [...first.toolsAdded ?? [], structuredClone(reply)]
    this.#run = run
  }

  sent(payload: unknown) {
    this.#sent = !!this.#run && declared(payload)
  }

  observe(event: AssistantMessageEvent) {
    // Completions can append later prose to the *same* text block as the preamble.
    if (event.type === 'toolcall_start') {this.#started = true}
    if (event.type === 'text_delta' && this.#started && event.delta.trim()) {this.#sent = false}
    if (event.type !== 'toolcall_end') {return}
    if (this.#completed) {this.#sent = false}
    this.#completed = event.toolCall
  }

  // Pi awaits message_end and replaces the message in place before collecting calls for execution.
  take(message: AssistantMessage, run: AbortSignal | undefined) {
    const completed = this.#completed
    const responses = message.api === 'openai-responses' || message.api === 'openai-codex-responses' || message.api === 'azure-openai-responses'
    const authorized = (this.#sent === true || (this.#sent === 'responses' && responses)) && run && this.#run === run && !run.aborted
    this.#completed = undefined
    this.#run = undefined
    this.#sent = false
    const calls = message.content.filter(part => part.type === 'toolCall')
    if (this.#collision || (!calls.some(call => call.name === reply.name) && completed?.name !== reply.name)) {return}
    if (authorized && calls.length === 1 && calls[0] === completed && message.stopReason === 'toolUse') {
      const after = message.content.slice(message.content.indexOf(completed) + 1)
      if (!after.some(part => part.type === 'text' && part.text.trim())) {return decode(completed) ?? null}
    }
    return null
  }

  privateCall(name: string) {
    return !name || (!this.#collision && name === reply.name)
  }

  // The SDK's partial is mutable. Classify each fragment before serializing or buffering it.
  privateUpdate(event: AgentSessionEvent) {
    if (event.type !== 'message_update') {return false}
    const update = event.assistantMessageEvent
    if ('partial' in update && update.partial.content.some(part => part.type === 'toolCall' && this.privateCall(part.name))) {return true}
    if (update.type === 'toolcall_end') {return this.privateCall(update.toolCall.name)}
    if (update.type !== 'toolcall_start' && update.type !== 'toolcall_delta') {return false}
    const call = update.partial.content[update.contentIndex]
    return call?.type !== 'toolCall' || this.privateCall(call.name)
  }
}
