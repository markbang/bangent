import type {
  AgentMessage,
  AssistantMessage,
  AssistantMessageEvent,
  HostStatus,
  PiStateInfo,
  SessionRecord,
  ToolCall,
  ToolResult,
  UiDialog,
  UiRequest,
} from './pi'
import type { CurrentAnswer } from './current-answer'
import { isDialog } from './pi'

/** One tool call Pi is executing or has executed since the run began. */
export type ToolRun = {
  toolCallId: string
  toolName: string
  args: unknown
  partialResult?: ToolResult
  result?: ToolResult
  isError?: boolean
  running: boolean
  durationMs?: number
}

export type Notice = { id: string; message: string; kind: 'info' | 'warning' | 'error' }

/**
 * Everything a client shows of one session, folded from Pi's records. The server keeps one per live session, so a client that
 * connects mid-run gets the same view it would have built from the start; the client keeps folding the records after it.
 */
export type SessionView = {
  currentAnswer?: CurrentAnswer | undefined
  host: { status: HostStatus | 'stopped'; error?: string }
  messages: Array<AgentMessage>
  /** The assistant message streaming now, rebuilt from its deltas. */
  streaming: AssistantMessage | null
  /** Arguments of tool calls still streaming, as the raw JSON so far, by content index. */
  partialArgs: Record<number, string>
  tools: Record<string, ToolRun>
  /** A result delivered on this transcript, not merely advertised in the rail. */
  resultId?: string | undefined
  /** Between `agent_start` and `agent_settled`. */
  running: boolean
  /** A new run has been accepted or started but has no visible assistant output yet. */
  awaitingResponse: boolean
  /** The last `receiptSpan` client submissions Pi accepted: prompts (queued and extension-handled too) and `!` commands. */
  promptReceipts: Array<string>
  queue: { steering: Array<string>; followUp: Array<string> }
  compacting: string | null
  retry: { attempt: number; maxAttempts: number; errorMessage: string } | null
  /** A `!` command running now and its output so far. */
  bash: { id: string; command: string; output: string } | null
  dialogs: Array<UiDialog>
  statuses: Record<string, string>
  widgets: Record<string, { lines: Array<string>; placement: 'aboveEditor' | 'belowEditor' }>
  notices: Array<Notice>
  /** How many notices there have been, for their ids. */
  noticeCount: number
  /** Text an extension put in the editor; `id` changes with each request. */
  editorText: { id: string; text: string } | null
  /** Wall-clock duration of a finished run, keyed by the timestamp of its last assistant message. */
  turns: Array<{ timestamp: number; durationMs: number }>
  state: PiStateInfo
}

const maxNotices = 3

/** How many receipts a view keeps: enough for every submission a client can still be waiting on. */
export const receiptSpan = 64

function notice(view: SessionView, message: string, kind: Notice['kind']): SessionView {
  const noticeCount = view.noticeCount + 1
  return { ...view, noticeCount, notices: [...view.notices, { id: `notice-${noticeCount}`, message, kind }].slice(-maxNotices) }
}

export function createSessionView(init: Partial<Pick<SessionView, 'messages' | 'state' | 'host'>> = {}): SessionView {
  return {
    host: init.host ?? { status: 'stopped' },
    messages: init.messages ?? [],
    streaming: null,
    partialArgs: {},
    tools: {},
    running: false,
    awaitingResponse: false,
    promptReceipts: [],
    queue: { steering: [], followUp: [] },
    compacting: null,
    retry: null,
    bash: null,
    dialogs: [],
    statuses: {},
    widgets: {},
    notices: [],
    noticeCount: 0,
    editorText: null,
    turns: [],
    state: init.state ?? {},
  }
}

function withBlock(message: AssistantMessage, index: number, block: AssistantMessage['content'][number]): AssistantMessage {
  const content = [...message.content]
  content[index] = block
  return { ...message, content }
}

function applyDelta(view: SessionView, event: AssistantMessageEvent): SessionView {
  const message: AssistantMessage = view.streaming ?? { role: 'assistant', content: [], stopReason: 'pending', timestamp: Date.now() }
  switch (event.type) {
    case 'text_start':
      return { ...view, streaming: withBlock(message, event.contentIndex, { type: 'text', text: '' }) }
    case 'text_delta': {
      const block = message.content[event.contentIndex]
      const text = (block?.type === 'text' ? block.text : '') + event.delta
      return { ...view, streaming: withBlock(message, event.contentIndex, { type: 'text', text }) }
    }
    case 'text_end':
      return { ...view, streaming: withBlock(message, event.contentIndex, { type: 'text', text: event.content }) }
    case 'thinking_start':
      return { ...view, streaming: withBlock(message, event.contentIndex, { type: 'thinking', thinking: '' }) }
    case 'thinking_delta': {
      const block = message.content[event.contentIndex]
      const thinking = (block?.type === 'thinking' ? block.thinking : '') + event.delta
      return { ...view, streaming: withBlock(message, event.contentIndex, { type: 'thinking', thinking }) }
    }
    case 'thinking_end':
      return { ...view, streaming: withBlock(message, event.contentIndex, { type: 'thinking', thinking: event.content }) }
    case 'toolcall_start': {
      const call: ToolCall = { type: 'toolCall', id: event.id, name: event.toolName, arguments: {} }
      return { ...view, streaming: withBlock(message, event.contentIndex, call), partialArgs: { ...view.partialArgs, [event.contentIndex]: '' } }
    }
    case 'toolcall_delta':
      return { ...view, streaming: message, partialArgs: { ...view.partialArgs, [event.contentIndex]: (view.partialArgs[event.contentIndex] ?? '') + event.delta } }
    case 'toolcall_end': {
      const { [event.contentIndex]: _done, ...partialArgs } = view.partialArgs
      return { ...view, streaming: withBlock(message, event.contentIndex, event.toolCall), partialArgs }
    }
    default:
      return view
  }
}

function hasVisibleOutput(message: AssistantMessage): boolean {
  return message.stopReason === 'error' || message.stopReason === 'aborted' ||
    message.content.some((block) => block.type === 'toolCall' || (block.type === 'text' ? block.text : block.thinking).trim() !== '')
}

function applyUi(view: SessionView, request: UiRequest): SessionView {
  if (isDialog(request)) {return view.dialogs.some((dialog) => dialog.id === request.id) ? view : { ...view, dialogs: [...view.dialogs, request] }}
  switch (request.method) {
    case 'notify':
      return notice(view, request.message, request.notifyType ?? 'info')
    case 'setStatus': {
      const { [request.statusKey]: _old, ...statuses } = view.statuses
      return { ...view, statuses: request.statusText === undefined ? statuses : { ...statuses, [request.statusKey]: request.statusText } }
    }
    case 'setWidget': {
      const { [request.widgetKey]: _old, ...widgets } = view.widgets
      if (request.widgetLines === undefined) {return { ...view, widgets }}
      return { ...view, widgets: { ...widgets, [request.widgetKey]: { lines: request.widgetLines, placement: request.widgetPlacement ?? 'aboveEditor' } } }
    }
    case 'setTitle':
      return view
    case 'set_editor_text':
      return { ...view, editorText: { id: request.id, text: request.text } }
  }
}

function finishedTools(tools: Record<string, ToolRun>): Record<string, ToolRun> {
  return Object.fromEntries(Object.entries(tools).filter(([, run]) => run.running))
}

/** Folds one record into the view. Pure: the same records in the same order give the same view on the server and the client. */
export function applyRecord(view: SessionView, record: SessionRecord): SessionView {
  switch (record.type) {
    case 'agent_start':
      return { ...view, resultId: undefined, running: true, awaitingResponse: !view.running || view.awaitingResponse }
    case 'agent_settled':
      return { ...view, resultId: record.resultId, running: false, awaitingResponse: false, retry: null, streaming: null, partialArgs: {}, tools: finishedTools(view.tools) }
    case 'message_start':
      if (record.message.role !== 'assistant') {return view}
      return { ...view, awaitingResponse: view.awaitingResponse && !hasVisibleOutput(record.message), streaming: { ...record.message, content: [...record.message.content] }, partialArgs: {} }
    case 'message_update': {
      const next = applyDelta(view, record.assistantMessageEvent)
      return view.awaitingResponse && next.streaming && hasVisibleOutput(next.streaming) ? { ...next, awaitingResponse: false } : next
    }
    case 'message_end':
      if (record.message.role === 'assistant') {return { ...view, awaitingResponse: view.awaitingResponse && !hasVisibleOutput(record.message), streaming: null, partialArgs: {}, messages: [...view.messages, record.message] }}
      return { ...view, resultId: record.resultId ?? view.resultId, messages: [...view.messages, record.message] }
    case 'tool_execution_start':
      return { ...view, awaitingResponse: false, tools: { ...view.tools, [record.toolCallId]: { toolCallId: record.toolCallId, toolName: record.toolName, args: record.args, running: true } } }
    case 'tool_execution_update': {
      const run = view.tools[record.toolCallId] ?? { toolCallId: record.toolCallId, toolName: record.toolName, args: record.args, running: true }
      return { ...view, tools: { ...view.tools, [record.toolCallId]: { ...run, partialResult: record.partialResult } } }
    }
    case 'tool_execution_end': {
      const run = view.tools[record.toolCallId] ?? { toolCallId: record.toolCallId, toolName: record.toolName, args: undefined, running: true }
      const ended: ToolRun = { ...run, running: false, result: record.result, isError: record.isError, ...(record.durationMs !== undefined && { durationMs: record.durationMs }) }
      return { ...view, tools: { ...view.tools, [record.toolCallId]: ended } }
    }
    case 'bangent_prompt_taken':
      return { ...view, awaitingResponse: view.awaitingResponse || (record.started === true && !view.running), promptReceipts: [...view.promptReceipts.slice(1 - receiptSpan), record.requestId] }
    case 'queue_update':
      return { ...view, queue: { steering: record.steering, followUp: record.followUp } }
    case 'session_info_changed': {
      const { sessionName: _old, ...state } = view.state
      return { ...view, state: record.name === undefined ? state : { ...state, sessionName: record.name } }
    }
    case 'thinking_level_changed':
      return { ...view, state: { ...view.state, thinkingLevel: record.level } }
    case 'compaction_start':
      return { ...view, compacting: record.reason }
    case 'compaction_end': {
      const ended = { ...view, compacting: null }
      return !record.aborted && record.errorMessage !== undefined ? notice(ended, `Compaction failed: ${record.errorMessage}`, 'error') : ended
    }
    case 'auto_retry_start':
      return { ...view, retry: { attempt: record.attempt, maxAttempts: record.maxAttempts, errorMessage: record.errorMessage } }
    case 'auto_retry_end': {
      const ended = { ...view, retry: null }
      return record.success ? ended : notice(ended, record.finalError ?? 'The model failed after retrying.', 'error')
    }
    case 'bash_execution_update':
      return view.bash ? { ...view, bash: { ...view.bash, output: view.bash.output + record.delta } } : view
    case 'extension_error':
      return notice(view, `${record.extensionPath} (${record.event}): ${record.error}`, 'error')
    case 'extension_ui_request':
      return applyUi(view, record)
    case 'bangent_host':
      return { ...view, host: { status: record.status, ...(record.error !== undefined && { error: record.error }) }, ...(record.status === 'exited' && { running: false, awaitingResponse: false, streaming: null, dialogs: [], bash: null }) }
    case 'bangent_messages':
      return { ...view, messages: record.messages, turns: record.turns ?? view.turns, promptReceipts: record.receipts?.slice(-receiptSpan) ?? view.promptReceipts }
    case 'bangent_answer':
      return { ...view, currentAnswer: record.currentAnswer ?? undefined }
    case 'bangent_state':
      return { ...view, state: { ...view.state, ...record.state } }
    case 'bangent_ui_closed':
      return { ...view, dialogs: view.dialogs.filter((dialog) => dialog.id !== record.id) }
    case 'bangent_error':
      return notice(view, record.message, 'error')
    case 'bangent_bash':
      return { ...view, bash: record.done ? null : { id: record.id, command: record.command, output: '' } }
    case 'bangent_turn':
      return { ...view, turns: [...view.turns, { timestamp: record.timestamp, durationMs: record.durationMs }] }
    default:
      return view
  }
}
