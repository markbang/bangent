import { expiredProjectDefault, inlineEditLimit, replyRuns } from '@bangent/protocol'
import type { AgentMessage, AssistantMessage, FoldedTrace, SessionView, Usage } from '@bangent/protocol'
import { pageBytes, snapshotBytes, snapshotTurns } from './transcript-page'

type Source = {
  view: SessionView
  epoch: string
  traceEpoch: string
  readPage: (view: SessionView, start: number, end: number) => Array<AgentMessage>
}

function addUsage(total: Usage | undefined, usage: Usage) {
  if (!total) {return { ...usage, cost: { ...usage.cost } }}
  for (const key of ['input', 'output', 'cacheRead', 'cacheWrite'] as const) {
    total[key] += usage[key]
    total.cost[key] += usage.cost[key]
  }
  total.totalTokens += usage.totalTokens
  total.cost.total += usage.cost.total
  return total
}

/** Match blocksOf: the last visible item is outside the disclosure only if it is text. */
function fold(entries: Array<AgentMessage>, from: number, source: Source): Array<AgentMessage> {
  const end = from + entries.length
  // A pending batch still needs its call ids for subsequent tool events.
  if (source.view.running && end === source.view.messages.length) {
    let tail = entries.length - 1
    const completed = new Set<string>()
    while (tail >= 0) {
      const entry = entries[tail]
      if (entry.role === 'assistant') {break}
      if (entry.role === 'toolResult') {completed.add(entry.toolCallId)}
      tail--
    }
    const latest = entries[tail]
    if (latest?.role === 'assistant' && latest.content.some(part => part.type === 'toolCall' && !completed.has(part.id))) {
      return tail > 0 ? [...fold(entries.slice(0, tail), from, source), ...entries.slice(tail)] : entries
    }
  }
  const counts: FoldedTrace = {
    from, end, epoch: source.epoch, traceEpoch: source.traceEpoch, answer: end - 1, slot: 0,
    toolCount: 0, messageCount: 0, thoughtCount: 0, failures: 0,
  }
  let last: AssistantMessage | undefined
  let text: string | undefined
  let usage: Usage | undefined
  const pending = new Set<string>()
  const edited = new Set<string>()
  for (const entry of entries) {
    if (entry.role === 'toolResult' && entry.toolName === 'edit' && !entry.isError) {edited.add(entry.toolCallId)}
  }
  for (const [offset, message] of entries.entries()) {
    if (message.role === 'toolResult') {
      if (pending.delete(message.toolCallId) && message.isError) {counts.failures++}
      if (message.details === expiredProjectDefault) {counts.expired = true}
      continue
    }
    if (message.role !== 'assistant') {continue}
    last = message
    if (message.usage) {usage = addUsage(usage, message.usage)}
    const runs = replyRuns(message)
    let run = 0
    for (const [slot, part] of message.content.entries()) {
      if (part.type === 'text') {
        const combined = runs?.[run]
        if (combined && slot !== combined.last) {continue}
        run++
        const value = combined?.text ?? part.text
        if (!value.trim()) {continue}
        counts.messageCount++
        text = value
        counts.answer = from + offset
        counts.slot = combined?.first ?? slot
      } else if (part.type === 'thinking') {
        if (!part.thinking.trim()) {continue}
        counts.thoughtCount++
        text = undefined
      } else {
        counts.toolCount++
        pending.add(part.id)
        if (part.name === 'edit' && edited.has(part.id)) {
          const path = part.arguments.path ?? part.arguments.file_path
          if (typeof path === 'string' && path.trim()) {
            counts.edits ??= { total: 0, recent: [] }
            counts.edits.total++
            counts.edits.recent.push({ id: part.id, path })
            if (counts.edits.recent.length > inlineEditLimit) {counts.edits.recent.shift()}
          }
        }
        text = undefined
      }
    }
  }
  if (text !== undefined) {counts.messageCount--}
  if (!last || !counts.toolCount && !counts.thoughtCount && !counts.messageCount) {return entries}
  counts.failures += pending.size
  return [{ ...last, ...(usage && { usage }), content: text === undefined ? [] : [{ type: 'text', text }], folded: counts }]
}

function inTurn(message: AgentMessage) {
  return message.role === 'assistant' || message.role === 'toolResult' || message.role === 'system' || (message.role === 'custom' && !message.display)
}

function outerMessage(message: AgentMessage): AgentMessage {
  if (message.role === 'system' || (message.role === 'custom' && !message.display)) {
    return { role: 'system', content: '', timestamp: message.timestamp }
  }
  return message
}

// A page edge must not turn an intermediate reply into a final answer.
function continues(messages: ReadonlyArray<AgentMessage>, at: number) {
  const previous = messages[at - 1]
  const next = messages[at]
  if (!previous || !next) {return false}
  if (previous.role === 'assistant' && (previous.stopReason === 'aborted' || previous.stopReason === 'error' || previous.interactiveUnavailable)) {return false}
  return inTurn(previous) && inTurn(next)
}

/** Charge only outer messages against the page budget, never the hidden work or tool output. */
export function foldedPage(source: Source, direction: 'snapshot' | 'before' | 'after', boundary: number) {
  const { view, readPage } = source
  const { messages } = view
  const forward = direction === 'after'
  const budget = direction === 'snapshot' ? snapshotBytes : pageBytes
  let start = boundary
  if (forward) {while (continues(messages, start)) {start--}}
  let end = start
  let bytes = 0
  let prompts = 0
  const groups: Array<Array<AgentMessage>> = []
  while (forward ? end < messages.length && bytes < budget : start > 0) {
    let lo = forward ? end : start - 1
    let hi = forward ? end + 1 : start
    if (forward) {while (continues(messages, hi)) {hi++}}
    else {while (continues(messages, lo)) {lo--}}
    const group = fold(readPage(view, lo, hi), lo, source).map(outerMessage)
    bytes += JSON.stringify(group).length
    if (!forward && groups.length && bytes > budget) {break}
    groups.push(group)
    if (forward) {end = hi} else {start = lo}
    if (direction === 'snapshot' && messages[lo].role === 'user' && ++prompts === snapshotTurns) {break}
  }
  return { start, end, messages: (forward ? groups : groups.reverse()).flat() }
}
