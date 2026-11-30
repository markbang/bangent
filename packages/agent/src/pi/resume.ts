import type { AgentMessage, ToolCall } from '@bangent/protocol'
import type { AgentSession } from '@earendil-works/pi-coding-agent'

type SessionMessage = AgentSession['messages'][number]
type SessionToolCall = Extract<Extract<SessionMessage, { role: 'assistant' }>['content'][number], { type: 'toolCall' }>
export type PendingCall = Omit<ToolCall | SessionToolCall, 'type'>
type InterruptedRun = { resumable: boolean; pending: Array<PendingCall> }

/**
 * What a run the server stopped in the middle of left behind, read from the conversation (ADR 0020):
 * - `pending`: the tool calls of the last assistant message that have no result yet;
 * - `resumable`: whether Pi has more to do. A run that ended on an assistant answer (done, stopped, failed) has not; one that
 *   ended on a prompt, a tool result or an unanswered tool call has.
 */
export function interruptedRun(messages: ReadonlyArray<AgentMessage | SessionMessage>): InterruptedRun {
  let last = messages.length - 1
  while (last >= 0 && messages[last].role === 'system') {last--}
  if (last < 0) {return { resumable: false, pending: [] }}
  let assistant = last
  while (assistant >= 0 && messages[assistant].role === 'toolResult') {assistant--}
  const message = messages[assistant]
  if (message?.role !== 'assistant') {return { resumable: messages[last].role !== 'assistant', pending: [] }}
  const answered = new Set(messages.slice(assistant + 1).flatMap((next) => (next.role === 'toolResult' ? [next.toolCallId] : [])))
  const pending = message.content.flatMap((block) => (block.type === 'toolCall' && !answered.has(block.id) ? [{ id: block.id, name: block.name, arguments: block.arguments }] : []))
  const calledTools = message.stopReason === 'toolUse' && message.content.some((block) => block.type === 'toolCall')
  return { resumable: calledTools, pending: calledTools ? pending : [] }
}

export const resumeNote =
  'bangent restarted while you were working on this. Continue the task from where it stopped. A tool call that was cut off says so in its result; check what it did before you run it again.'

export const interruptedText = (name: string) =>
  `Interrupted: bangent restarted while this ${name} call ran, so it has no result. It may or may not have taken effect; check before running it again.`
