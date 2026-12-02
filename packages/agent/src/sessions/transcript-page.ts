import type { AgentMessage, JsonObject } from '@bangent/protocol'

/** JSON bytes of one page of Pi's messages: a few hundred KB to send, not the whole transcript. */
export const pageBytes = 300_000

const bytesOf = (message: AgentMessage) => JSON.stringify(message).length

/** Keep the call, its display target, and its result status, not the payloads. */
export function compactMessage(message: AgentMessage): AgentMessage {
  if (message.role === 'toolResult') {
    const { toolCallId, toolName, isError, timestamp } = message
    return { role: 'toolResult', toolCallId, toolName, isError, timestamp, content: [], outputDeferred: true }
  }
  if (message.role !== 'assistant') {return message}
  return { ...message, content: message.content.map((block) => {
    if (block.type !== 'toolCall') {return block}
    const args: JsonObject = {}
    for (const key of ['path', 'file_path', 'command', 'pattern']) {
      const value = block.arguments[key]
      if (typeof value === 'string' && value !== '') {
        args[key] = value.length > 512 ? `${value.slice(0, 512)}...` : value
        break
      }
    }
    return { ...block, arguments: args }
  }) }
}

/**
 * The index a page ending at `end` starts at: as many of the messages before it as fit in `budget`. A page never starts on a
 * tool result, which cannot render without the call before it, and always carries at least one message.
 */
export function pageStart(messages: ReadonlyArray<AgentMessage>, end: number, budget = pageBytes, compact = false): number {
  let start = end
  let bytes = 0
  while (start > 0) {
    const message = messages[start - 1]
    const size = bytesOf(compact ? compactMessage(message) : message)
    if (bytes > 0 && bytes + size > budget) {break}
    start--
    bytes += size
  }
  while (start > 0 && messages[start].role === 'toolResult') {start--}
  return start
}
