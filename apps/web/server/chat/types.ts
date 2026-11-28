import type { UIMessage } from 'ai'

// Subset of Pi's JSON event stream: https://docs.pi.dev/latest/json
// Pi messages carry no id; the mapper assigns one per assistant message.

export type PiTextContent = { type: 'text'; text: string }
export type PiImageContent = { type: 'image'; data: string; mimeType: string }
export type PiThinkingContent = { type: 'thinking'; thinking: string; redacted?: boolean }
export type PiToolCall = { type: 'toolCall'; id: string; name: string; arguments: Record<string, unknown> }

export type PiStopReason = 'pending' | 'stop' | 'length' | 'toolUse' | 'error' | 'aborted' | 'deferred'

export type PiUserMessage = {
  role: 'user'
  content: string | Array<PiTextContent | PiImageContent>
  timestamp: number
}

export type PiAssistantMessage = {
  role: 'assistant'
  content: Array<PiTextContent | PiThinkingContent | PiToolCall>
  stopReason: PiStopReason
  errorMessage?: string
  timestamp: number
}

export type PiToolResultMessage = {
  role: 'toolResult'
  toolCallId: string
  toolName: string
  content: Array<PiTextContent | PiImageContent>
  isError: boolean
  timestamp: number
}

export type PiAgentMessage = PiUserMessage | PiAssistantMessage | PiToolResultMessage | { role: string; timestamp: number }

export type PiAssistantMessageEvent =
  | { type: 'text_start'; contentIndex: number }
  | { type: 'text_delta'; contentIndex: number; delta: string }
  | { type: 'text_end'; contentIndex: number; content: string }
  | { type: 'thinking_start'; contentIndex: number }
  | { type: 'thinking_delta'; contentIndex: number; delta: string }
  | { type: 'thinking_end'; contentIndex: number; content: string }
  | { type: 'toolcall_start'; contentIndex: number; id: string; toolName: string }
  | { type: 'toolcall_delta'; contentIndex: number; delta: string }
  | { type: 'toolcall_end'; contentIndex: number; toolCall: PiToolCall }

export type PiEvent =
  | { type: 'agent_start' }
  | { type: 'agent_end'; messages: PiAgentMessage[]; willRetry: boolean }
  | { type: 'agent_settled'; aborted: boolean }
  | { type: 'turn_start' }
  | { type: 'turn_end'; message: PiAssistantMessage; toolResults: PiToolResultMessage[] }
  | { type: 'message_start'; message: PiAgentMessage }
  | { type: 'message_update'; assistantMessageEvent: PiAssistantMessageEvent }
  | { type: 'message_end'; message: PiAgentMessage }
  | { type: 'tool_execution_start'; toolCallId: string; toolName: string; args: unknown }
  | { type: 'tool_execution_update'; toolCallId: string; toolName: string; args: unknown; partialResult: unknown }
  | { type: 'tool_execution_end'; toolCallId: string; toolName: string; result: unknown; isError: boolean }
  | PiExtensionUIRequest

/** A bash command the tool bridge holds until the user answers; attached by the host to the `confirm` Pi asks for it. */
export type PiBridgeApproval = { approvalId: string; argv: string[]; cwd: string; reason?: string; command: string }

export type PiExtensionUIRequest = {
  type: 'extension_ui_request'
  id: string
  method: string
  title?: string
  message?: string
  timeout?: number
  approval?: PiBridgeApproval
}

export type SandboxRunInput = {
  runId: string
  chatId?: string
  /** The account the run is for; a provider with workspaces keeps each account's under its own directory. */
  userId?: string
  messages: UIMessage[]
  /** Model id the browser picked; the provider decides how to honour it. */
  model?: string
}

export type ApprovalAnswer = { runId: string; requestId: string; confirmed: boolean }

/** A run failure whose message is meant for the user: the chat shows it as the run's error. It never holds a secret. */
export class SandboxRunError extends Error {
  override name = 'SandboxRunError'
}

/** Runs one agent prompt inside the conversation's sandbox and yields Pi events. */
export interface SandboxProvider {
  run(input: SandboxRunInput): AsyncIterable<PiEvent>
  /** Answers a `data-approval` part of a live run; false if the run has no such open approval. */
  respond?(answer: ApprovalAnswer): boolean | Promise<boolean>
  /** Ends a live run and everything it started; resolves once nothing of it is left running. False if the run is not live. */
  stop?(runId: string): boolean | Promise<boolean>
  /** The directory a chat session's tools work in, if the provider has one per session. */
  workspaceOf?(chatId: string, userId?: string): string | undefined
  /** The chat session's changes against the main folder (ADR 0010); none for a session that runs on no layer. */
  changes?(chatId: string, userId?: string): Promise<LayerChange[]>
  /** Lands the named changes (default: all) in the main folder; `overwrite` keeps the chat's version where main changed too. */
  apply?(chatId: string, userId: string | undefined, request: { paths?: string[]; overwrite?: boolean }): Promise<LayerChange[]>
  /** Takes the named changes (default: all) out of the chat's layer; the main folder is not touched. */
  discard?(chatId: string, userId: string | undefined, request: { paths?: string[] }): Promise<LayerChange[]>
}

/** A path the chat added, changed or deleted against the main folder; `conflict`: main changed it too since the chat did. */
export type LayerChange = { path: string; kind: 'added' | 'modified' | 'deleted'; dir: boolean; conflict: boolean }
