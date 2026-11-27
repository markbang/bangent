import type { FinishReason, UIMessageChunk } from 'ai'
import type { PiAssistantMessage, PiAssistantMessageEvent, PiEvent, PiStopReason } from './types'

export type PiMapState = {
  readonly runId: string
  readonly started: boolean
  readonly messageCount: number
  readonly messageId: string | undefined
  readonly stopReason: PiStopReason | undefined
  readonly toolInputs: Readonly<Record<string, { toolCallId: string; text: string }>>
}

export function initialPiMapState(runId: string): PiMapState {
  return { runId, started: false, messageCount: 0, messageId: undefined, stopReason: undefined, toolInputs: {} }
}

/** The `data-approval` part: answer it at `POST /api/chat/<runId>/approvals/<requestId>`. */
export type ApprovalPartData = { runId: string; requestId: string; approvalId: string; question: string; command: string }

export type PiMapResult = { state: PiMapState; chunks: UIMessageChunk[] }

const finishReasons: Record<PiStopReason, FinishReason> = {
  pending: 'other',
  stop: 'stop',
  length: 'length',
  toolUse: 'tool-calls',
  error: 'error',
  aborted: 'interrupted',
  deferred: 'other',
}

export function mapPiEvent(state: PiMapState, event: PiEvent): PiMapResult {
  switch (event.type) {
    case 'message_start': {
      if (event.message.role !== 'assistant') return { state, chunks: [] }
      const messageId = `${state.runId}-${state.messageCount + 1}`
      const chunks: UIMessageChunk[] = state.started ? [] : [{ type: 'start', messageId }]
      chunks.push({ type: 'start-step' })
      return { state: { ...state, started: true, messageCount: state.messageCount + 1, messageId, toolInputs: {} }, chunks }
    }

    case 'message_update':
      return mapAssistantEvent(state, event.assistantMessageEvent)

    case 'message_end': {
      if (event.message.role !== 'assistant' || state.messageId === undefined) return { state, chunks: [] }
      const message = event.message as PiAssistantMessage
      const chunks: UIMessageChunk[] = []
      if (message.stopReason === 'error') {
        chunks.push({ type: 'error', errorText: message.errorMessage ?? 'The model returned an error.' })
      }
      chunks.push({ type: 'finish-step' })
      return { state: { ...state, messageId: undefined, stopReason: message.stopReason }, chunks }
    }

    case 'tool_execution_update':
      return {
        state,
        chunks: [
          { type: 'tool-output-available', toolCallId: event.toolCallId, output: event.partialResult, dynamic: true, preliminary: true },
        ],
      }

    case 'tool_execution_end':
      return {
        state,
        chunks: [
          event.isError
            ? { type: 'tool-output-error', toolCallId: event.toolCallId, errorText: errorText(event.result), dynamic: true }
            : { type: 'tool-output-available', toolCallId: event.toolCallId, output: event.result, dynamic: true },
        ],
      }

    // Only a dialog the host linked to a pending bridge approval becomes a part; the host dismisses every other dialog.
    case 'extension_ui_request': {
      const { approval } = event
      if (approval === undefined) return { state, chunks: [] }
      const data: ApprovalPartData = { runId: state.runId, requestId: event.id, approvalId: approval.approvalId, question: event.title ?? 'Run this command?', command: approval.command }
      const chunks: UIMessageChunk[] = state.started ? [] : [{ type: 'start' }]
      chunks.push({ type: 'data-approval', id: event.id, data })
      return { state: { ...state, started: true }, chunks }
    }

    case 'agent_settled': {
      const reason: FinishReason = event.aborted ? 'interrupted' : finishReasons[state.stopReason ?? 'stop']
      const chunks: UIMessageChunk[] = state.started ? [] : [{ type: 'start' }]
      chunks.push({ type: 'finish', finishReason: reason })
      return { state: { ...state, started: true }, chunks }
    }

    // Agent and turn lifecycle, tool_execution_start, and any Pi event this
    // mapper does not know are intentionally ignored: they carry no UI part.
    default:
      return { state, chunks: [] }
  }
}

function mapAssistantEvent(state: PiMapState, event: PiAssistantMessageEvent): PiMapResult {
  const messageId = state.messageId
  if (messageId === undefined) return { state, chunks: [] }
  const textId = `${messageId}:text:${event.contentIndex}`
  const reasoningId = `${messageId}:reasoning:${event.contentIndex}`

  switch (event.type) {
    case 'text_start':
      return { state, chunks: [{ type: 'text-start', id: textId }] }
    case 'text_delta':
      return { state, chunks: [{ type: 'text-delta', id: textId, delta: event.delta }] }
    case 'text_end':
      return { state, chunks: [{ type: 'text-end', id: textId }] }
    case 'thinking_start':
      return { state, chunks: [{ type: 'reasoning-start', id: reasoningId }] }
    case 'thinking_delta':
      return { state, chunks: [{ type: 'reasoning-delta', id: reasoningId, delta: event.delta }] }
    case 'thinking_end':
      return { state, chunks: [{ type: 'reasoning-end', id: reasoningId }] }
    case 'toolcall_start':
      return {
        state: { ...state, toolInputs: { ...state.toolInputs, [event.contentIndex]: { toolCallId: event.id, text: '' } } },
        chunks: [{ type: 'tool-input-start', toolCallId: event.id, toolName: event.toolName, dynamic: true }],
      }
    case 'toolcall_delta': {
      const input = state.toolInputs[event.contentIndex]
      if (input === undefined) return { state, chunks: [] }
      return {
        state: { ...state, toolInputs: { ...state.toolInputs, [event.contentIndex]: { ...input, text: input.text + event.delta } } },
        chunks: [{ type: 'tool-input-delta', toolCallId: input.toolCallId, inputTextDelta: event.delta }],
      }
    }
    case 'toolcall_end': {
      const { [event.contentIndex]: buffered, ...rest } = state.toolInputs
      const input = event.toolCall.arguments ?? parseJson(buffered?.text ?? '')
      return {
        state: { ...state, toolInputs: rest },
        chunks: [
          { type: 'tool-input-available', toolCallId: event.toolCall.id, toolName: event.toolCall.name, input, dynamic: true },
        ],
      }
    }
    default:
      return { state, chunks: [] }
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

function errorText(result: unknown): string {
  if (typeof result === 'string') return result
  const content = (result as { content?: unknown } | null)?.content
  if (Array.isArray(content)) {
    const text = content
      .filter((block): block is { type: 'text'; text: string } => block?.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text)
      .join('\n')
    if (text) return text
  }
  return JSON.stringify(result) ?? 'Tool failed.'
}
