import type { AgentMessage } from '@bangent/protocol'

/** JSON bytes of one page of Pi's messages: a few hundred KB to send, not the whole transcript. */
export const pageBytes = 300_000

const bytesOf = (message: AgentMessage) => JSON.stringify(message).length

/**
 * The index a page ending at `end` starts at: as many of the messages before it as fit in `budget`. A page never starts on a
 * tool result, which cannot render without the call before it, and always carries at least one message.
 */
export function pageStart(messages: ReadonlyArray<AgentMessage>, end: number, budget = pageBytes): number {
  let start = end
  let bytes = 0
  while (start > 0) {
    const size = bytesOf(messages[start - 1])
    if (bytes > 0 && bytes + size > budget) {break}
    start--
    bytes += size
  }
  while (start > 0 && messages[start].role === 'toolResult') {start--}
  return start
}
