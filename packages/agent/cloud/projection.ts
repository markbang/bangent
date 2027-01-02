import { createSessionView, receiptSpan } from '@bangent/protocol';
import type { AssistantMessage, PiStateInfo, UiDialog } from '@bangent/protocol';
import type { ConversationView, InboxState, LiveState } from '@earendil-works/pi-durable'
import { Events } from './protocol'
import { candidateStart, pendingProgram } from '../src/pi/printed-program'
import { Transcript, textOf, visible } from './transcript'
import type { Saved } from './transcript';

function isDialog(value: unknown): value is UiDialog {
  return !!value && typeof value === 'object' && 'type' in value && value.type === 'extension_ui_request' && 'id' in value && typeof value.id === 'string' &&
    'method' in value && typeof value.method === 'string' && ['confirm', 'input', 'select', 'editor'].includes(value.method)
}

function isInbox(value: unknown): value is InboxState {
  return !!value && typeof value === 'object' && 'items' in value && Array.isArray(value.items)
}

export class Projection {
  readonly history = new Transcript()
  readonly events = new Events()
  live: LiveState = {}
  queue = { steering: [] as Array<string>, followUp: [] as Array<string> }
  output = ''
  private progress?: { callId: string; text: string }

  get shell() {
    for (const tool of this.live.tools ?? []) {
      const { details } = tool
      if (tool.status !== 'done' && tool.name === 'bash' && tool.taskId && details && typeof details === 'object' &&
          'jobId' in details && typeof details.jobId === 'string') {
        const key = 'key' in details && typeof details.key === 'string' ? details.key : details.jobId
        return { taskId: tool.taskId, callId: tool.callId, jobId: details.jobId, key }
      }
    }
  }
  shellOutput(jobId: string, output: string) {
    const tool = this.shell
    if (!tool || tool.jobId !== jobId) {return}
    const text = output.slice(-16_000)
    if (this.progress?.callId === tool.callId && this.progress.text === text) {return}
    this.progress = { callId: tool.callId, text }
    this.events.send({ type: 'tool_execution_update', toolCallId: tool.callId, toolName: 'bash', args: {}, partialResult: { content: [{ type: 'text', text }] } })
  }

  get dialog() {
    for (const tool of this.live.tools ?? []) {
      const dialog = tool.details && typeof tool.details === 'object' && 'dialog' in tool.details && tool.details.dialog
      if (isDialog(dialog) && tool.taskId && tool.status !== 'done') {return { dialog, taskId: tool.taskId }}
    }
  }
  private get partial() {
    const message = this.live.generation?.message as AssistantMessage | undefined
    const partial = message && visible(message)
    if (partial?.role !== 'assistant') {return}
    const text = textOf(partial)
    if (candidateStart(text) >= 0 || pendingProgram(text) < text.length) {return}
    return partial
  }
  private tools() {
    const tools = createSessionView().tools
    for (const tool of this.live.tools ?? []) {
      if (tool.status === 'done' || tool.name === 'bangent_reply') {continue}
      const details = tool.details
      const output = this.progress?.callId === tool.callId ? this.progress.text
        : details && typeof details === 'object' && 'output' in details && typeof details.output === 'string' ? details.output : tool.output
      tools[tool.callId] = { toolCallId: tool.callId, toolName: tool.name, args: {}, running: true,
        ...(output && { partialResult: { content: [{ type: 'text', text: output }] } }) }
    }
    return tools
  }
  view(saved: Saved, state: PiStateInfo) {
    const view = createSessionView({ state, host: { status: 'running' }, messages: this.history.messages })
    view.running = !!this.live.run
    view.streaming = this.partial ?? null
    view.tools = this.tools()
    view.awaitingResponse = view.running && !view.streaming && !this.live.tools?.length
    view.queue = this.queue
    view.currentAnswer = this.history.answer
    view.compacting = this.live.compactions?.[0]?.trigger ?? null
    if (saved.terminal) {view.bash = { id: saved.terminal.requestId, command: saved.terminal.command, output: this.output }}
    if (!view.running) {view.resultId = saved.resultId}
    if (saved.editor) {view.dialogs.push(saved.editor.dialog)}
    if (this.dialog) {view.dialogs.push(this.dialog.dialog)}
    view.promptReceipts = saved.receipts.slice(-receiptSpan).map(item => item.id)
    return view
  }
  advance(value: ConversationView, pending?: string) {
    const previous = this.live
    const dialog = this.dialog
    const queue = this.queue
    const before = this.history.answer
    const tools = this.tools()
    this.live = value.docs['pi.live'] ?? {}
    if (this.progress && this.shell?.callId !== this.progress.callId) {this.progress = undefined}
    this.queue = { steering: [], followUp: [] }
    const inbox = value.docs['pi.inbox']
    for (const item of isInbox(inbox) ? inbox.items : []) {
      if (item.mode !== 'write') {
        const data = item.entry?.data
        const text = data && typeof data === 'object' && 'text' in data ? String(data.text) : String(item.content)
        this.queue[item.mode === 'steer' ? 'steering' : 'followUp'].push(text)
      }
    }
    if (JSON.stringify(queue) !== JSON.stringify(this.queue)) {this.events.send({ type: 'queue_update', ...this.queue })}
    if (this.live.run && !previous.run) {this.events.send({ type: 'agent_start' })}
    if (!previous.compactions?.length && this.live.compactions?.length) {this.events.send({ type: 'compaction_start', reason: this.live.compactions[0].trigger })}
    if (previous.compactions?.length && !this.live.compactions?.length) {
      this.events.send({ type: 'compaction_end', reason: previous.compactions[0].trigger, aborted: false, willRetry: false })
    }
    for (const entry of value.entries) {
      const message = this.history.append(entry)
      if (!message) {continue}
      if (message.role === 'toolResult') {
        this.events.send({ type: 'tool_execution_end', toolCallId: message.toolCallId, toolName: message.toolName,
          result: { content: message.content, details: message.details }, isError: message.isError })
      }
      this.events.send({ type: 'message_end', message })
    }
    if (before !== this.history.answer) {this.events.send({ type: 'bangent_answer', currentAnswer: this.history.answer ?? null })}
    if (this.live.generation?.message !== previous.generation?.message && this.partial) {this.events.send({ type: 'message_start', message: this.partial })}
    for (const { toolCallId, toolName, args, partialResult } of Object.values(this.tools())) {
      if (!tools[toolCallId]) {this.events.send({ type: 'tool_execution_start', toolCallId, toolName, args })}
      if (partialResult && JSON.stringify(partialResult) !== JSON.stringify(tools[toolCallId]?.partialResult)) {
        this.events.send({ type: 'tool_execution_update', toolCallId, toolName, args, partialResult })
      }
    }
    const changedDialog = dialog?.dialog.id !== this.dialog?.dialog.id
    if (changedDialog && dialog) {this.events.send({ type: 'bangent_ui_closed', id: dialog.dialog.id })}
    if (changedDialog && this.dialog) {this.events.send(this.dialog.dialog)}
    if (previous.run && !this.live.run) {
      const aborted = this.live.runFailure?.reason === 'aborted'
      if (this.live.runFailure && !aborted) {this.events.send({ type: 'bangent_error', message: `Pi: ${this.live.runFailure.reason}` })}
      this.events.send({ type: 'agent_settled', aborted, ...(!aborted && pending && { resultId: pending }) })
    }
    return changedDialog || !!previous.run !== !!this.live.run
  }
}
