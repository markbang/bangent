import type { AnswerProposal, CurrentAnswer } from './current-answer'
import type { JsonObject } from './json'

/**
 * Pi's RPC records as they cross the wire (`pi docs/rpc.md`, `docs/json.md`, `docs/message-types.md`,
 * `docs/rpc-extension-ui.md`, Pi 1.6.1). The server forwards them unchanged; bangent adds only the `bangent_*` records.
 */

export type TextContent = { type: 'text'; text: string }
export type ImageContent = { type: 'image'; data: string; mimeType: string }
export type ThinkingContent = { type: 'thinking'; thinking: string; redacted?: boolean }
export type ToolCall = { type: 'toolCall'; id: string; name: string; arguments: JsonObject }

export type Usage = {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  totalTokens: number
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number }
}

export type StopReason = 'pending' | 'stop' | 'length' | 'toolUse' | 'error' | 'aborted' | 'deferred'

export type SystemMessage = { role: 'system'; content: string | Array<TextContent>; timestamp: number }
export type UserMessage = { role: 'user'; content: string | Array<TextContent | ImageContent>; timestamp: number }
export const foldedTranscript = 'application/vnd.bangent.folded+json'

export const inlineEditLimit = 3

/** One collapsed process and its half-open range in the original Pi transcript. */
export type FoldedTrace = {
  epoch: string
  traceEpoch: string
  from: number
  end: number
  answer: number
  slot: number
  toolCount: number
  thoughtCount: number
  messageCount: number
  failures: number
  edits?: { total: number; recent: Array<{ id: string; path: string }> }
  expired?: true
}

export type AssistantMessage = {
  role: 'assistant'
  folded?: FoldedTrace
  /** False for new replies: Markdown is always literal. Old compact pages can carry a v1 intent. */
  interactiveReply?: boolean
  /** A recognized display attempt failed; keep the prose and offer a plain-text reply. */
  interactiveUnavailable?: true
  /** Owner-only handle to a withheld reply, never display data or source. */
  originalReplyId?: string
  /** Validated display data. Never part of the assistant's answer or next model context. */
  bangentView?: { version: 2; program: string; id?: string }
  bangentProposal?: AnswerProposal
  content: Array<TextContent | ThinkingContent | ToolCall>
  provider?: string
  model?: string
  usage?: Usage
  stopReason: StopReason
  errorMessage?: string
  timestamp: number
}
export type ToolResultMessage = {
  role: 'toolResult'
  toolCallId: string
  toolName: string
  content: Array<TextContent | ImageContent>
  details?: unknown
  isError: boolean
  timestamp: number
  /** A compact transcript page carries the status but leaves the original output on the server. */
  outputDeferred?: true
}
export type BashExecutionMessage = {
  role: 'bashExecution'
  command: string
  output: string
  exitCode?: number
  cancelled: boolean
  truncated: boolean
  fullOutputPath?: string
  excludeFromContext?: boolean
  timestamp: number
}
export type CustomMessage = { role: 'custom'; customType: string; content: string | Array<TextContent | ImageContent>; display: boolean; details?: unknown; timestamp: number }
export type BranchSummaryMessage = { role: 'branchSummary'; summary: string; timestamp: number }
export type CompactionSummaryMessage = { role: 'compactionSummary'; summary: string; tokensBefore: number; timestamp: number }

/** Every role Pi 1.6.1 sends. An extension can add roles; a client shows what it knows and skips the rest. */
export type AgentMessage =
  | SystemMessage
  | UserMessage
  | AssistantMessage
  | ToolResultMessage
  | BashExecutionMessage
  | CustomMessage
  | BranchSummaryMessage
  | CompactionSummaryMessage

export function messageSpan(message: AgentMessage): number {
  return message.role === 'assistant' && message.folded ? message.folded.end - message.folded.from : 1
}

export function messageCount(messages: ReadonlyArray<AgentMessage>): number {
  return messages.reduce((count, message) => count + messageSpan(message), 0)
}

export type ToolResult = { content: Array<TextContent | ImageContent>; details?: unknown }

/** A project_default error whose details survive compact replay without the tool output. */
export const expiredProjectDefault = 'project-default-expired'

export type AssistantMessageEvent =
  | { type: 'text_start'; contentIndex: number }
  | { type: 'text_delta'; contentIndex: number; delta: string }
  | { type: 'text_end'; contentIndex: number; content: string }
  | { type: 'thinking_start'; contentIndex: number }
  | { type: 'thinking_delta'; contentIndex: number; delta: string }
  | { type: 'thinking_end'; contentIndex: number; content: string }
  | { type: 'toolcall_start'; contentIndex: number; id: string; toolName: string }
  | { type: 'toolcall_delta'; contentIndex: number; delta: string }
  | { type: 'toolcall_end'; contentIndex: number; toolCall: ToolCall }
  | { type: 'start' | 'done' | 'error' }

/** Pi's session events (`pi docs/json.md`); records of other types are ignored. */
export type PiEvent =
  | { type: 'agent_start' }
  | { type: 'agent_end'; messages: Array<AgentMessage>; willRetry: boolean }
  | { type: 'agent_settled'; aborted: boolean; resultId?: string }
  | { type: 'turn_start' }
  | { type: 'turn_end'; message: AgentMessage; toolResults: Array<ToolResultMessage> }
  | { type: 'message_start'; message: AgentMessage }
  | { type: 'message_update'; assistantMessageEvent: AssistantMessageEvent }
  | { type: 'message_end'; message: AgentMessage; resultId?: string }
  | { type: 'tool_execution_start'; toolCallId: string; toolName: string; args: unknown }
  | { type: 'tool_execution_update'; toolCallId: string; toolName: string; args: unknown; partialResult: ToolResult }
  | { type: 'tool_execution_end'; toolCallId: string; toolName: string; result: ToolResult; isError: boolean; durationMs?: number }
  | { type: 'queue_update'; steering: Array<string>; followUp: Array<string> }
  | { type: 'session_info_changed'; name?: string }
  | { type: 'thinking_level_changed'; level: string }
  | { type: 'compaction_start'; reason: string }
  | { type: 'compaction_end'; reason: string; aborted: boolean; willRetry: boolean; errorMessage?: string }
  | { type: 'auto_retry_start'; attempt: number; maxAttempts: number; delayMs: number; errorMessage: string }
  | { type: 'auto_retry_end'; success: boolean; attempt: number; finalError?: string }
  | { type: 'bash_execution_update'; id?: string; delta: string }
  | { type: 'extension_error'; extensionPath: string; event: string; error: string }

type UiBase = { type: 'extension_ui_request'; id: string }

/** A dialog an extension waits on until the user answers it (`extension_ui_response`). */
export type UiDialog =
  | (UiBase & { method: 'select'; title: string; options: Array<string>; timeout?: number })
  | (UiBase & { method: 'confirm'; title: string; message?: string; timeout?: number })
  | (UiBase & { method: 'input'; title: string; placeholder?: string; timeout?: number })
  | (UiBase & { method: 'editor'; title: string; prefill?: string; timeout?: number })

export type UiRequest =
  | UiDialog
  | (UiBase & { method: 'notify'; message: string; notifyType?: 'info' | 'warning' | 'error' })
  | (UiBase & { method: 'setStatus'; statusKey: string; statusText?: string })
  | (UiBase & { method: 'setWidget'; widgetKey: string; widgetLines?: Array<string>; widgetPlacement?: 'aboveEditor' | 'belowEditor' })
  | (UiBase & { method: 'setTitle'; title: string })
  | (UiBase & { method: 'set_editor_text'; text: string })

export const dialogMethods: ReadonlySet<string> = new Set(['select', 'confirm', 'input', 'editor'])

export const isDialog = (request: UiRequest): request is UiDialog => dialogMethods.has(request.method)

/** The answer to a dialog: `value` for select, input and editor, `confirmed` for confirm, or `cancelled`. */
export type UiAnswer = { value: string } | { confirmed: boolean } | { cancelled: true }

export type ModelRef = { provider: string; id: string }

/** What a session runs on, from `get_state` and the commands that change it. */
export type PiStateInfo = {
  model?: ModelRef
  thinkingLevel?: string
  thinkingLevels?: Array<string>
  sessionName?: string
  autoCompactionEnabled?: boolean
}

export type HostStatus = 'starting' | 'running' | 'exited'

/** Records bangent adds to a session's stream. */
export type BangentRecord =
  | { type: 'bangent_host'; status: HostStatus; error?: string }
  /**
   * Pi's own messages, read again after something changed them outside the event stream: a `!` command, compaction, fork.
   * `receipts` are the request ids the session file records as taken, oldest first.
   */
  | { type: 'bangent_messages'; messages: Array<AgentMessage>; turns?: Array<{ timestamp: number; durationMs: number }>; receipts?: Array<string> }
  | { type: 'bangent_answer'; currentAnswer: CurrentAnswer | null }
  | { type: 'bangent_state'; state: PiStateInfo }
  /** A dialog was answered, by this client or another, or ran out of time. */
  | { type: 'bangent_ui_closed'; id: string }
  | { type: 'bangent_prompt_taken'; requestId: string; started?: true }
  | { type: 'bangent_bash'; id: string; command: string; done: boolean }
  /** How long a run took, measured by the server and keyed by its last assistant message. */
  | { type: 'bangent_turn'; timestamp: number; durationMs: number }
  /** The session continues in another bangent session (fork, clone). */
  | { type: 'bangent_moved'; sessionId: string }
  /** Something bangent asked of Pi failed: a prompt Pi refused, a `!` command that could not start. */
  | { type: 'bangent_error'; message: string }
  /** The cursor cannot be continued: fetch the session again. */
  | { type: 'bangent_reset' }

export type SessionRecord = PiEvent | UiRequest | BangentRecord

/** `GET /api/sessions/:id/commands`: what `/` offers, from Pi's `get_commands`. */
export type PiCommandInfo = { name: string; description?: string; source: 'extension' | 'prompt' | 'skill' | string }
