import type { AgentMessage, AssistantMessage } from './pi'

/** Only for old messages with no explicit format, never used to select a new response. */
export function wantsInteractiveReply(prompt: string) {
  if (prompt.length > 4096 || /```|~~~|openui-live|示例|代码|语法|围栏|解释|介绍|什么是|不要|无需|不需要|纯文本|命令行|组件|编程|实现|\b(?:code|syntax|fences?|examples?|explain|describe|what is|plain text|without|not|no|don't|cli|component|implement|settings form)\b/i.test(prompt)) {return false}
  return /可交互|交互式|(?:可以?|能)勾选|可编辑|实时重算|实时计算|自动重算|联动计算|(?:能|可以?)(?:调整|修改|改)(?:总?预算|人数)|\b(?:interactive|checkable|tickable|editable|recalculat(?:e|es|ing)\s+(?:live|instantly|automatically)|check off|tick off)\b/i.test(prompt)
}

/** Undefined means this record continues the same turn. */
export function interactiveIntent(message: AgentMessage) {
  if (message.role === 'assistant') {return message.bangentView ? false : message.interactiveReply}
  if (message.role === 'toolResult' || message.role === 'system' || (message.role === 'custom' && !message.display)) {return undefined}
  if (message.role !== 'user') {return false}
  if (typeof message.content === 'string') {return wantsInteractiveReply(message.content)}
  if (message.content.length > 64) {return false}
  const parts: Array<string> = []
  let length = 0
  for (const item of message.content) {
    if (item.type !== 'text') {continue}
    length += item.text.length
    if (length > 4096) {return false}
    parts.push(item.text)
  }
  return wantsInteractiveReply(parts.join('\n'))
}

/** Seed a compact page once, even when the prompt is many tool rounds earlier. */
export function interactiveTurn(messages: ReadonlyArray<AgentMessage>, index: number) {
  for (let i = index - 1; i >= 0; i--) {
    const intent = interactiveIntent(messages[i])
    if (intent !== undefined) {return intent}
  }
  return false
}

const marker = '```openui-live'
export { marker as interactiveMarker }

/** Preserve source offsets for search. Hide even the first backtick of a possible control block. */
export function interactiveAnswer(text: string, atEnd = true, continuation = '', context?: { earlierFence: boolean; truncated: boolean }) {
  if (!text.includes('`')) {return undefined}
  const at = /^[ \t]*```openui-live/im.exec(text)?.index
  if (at !== undefined) {return text.slice(0, at).trimEnd()}
  if (!atEnd) {return undefined}
  const line = Math.max(text.lastIndexOf('\n'), text.lastIndexOf('\r')) + 1
  const tail = text.slice(line).replace(/^[ \t]*/, '')
  if (!tail || tail.length >= marker.length) {return undefined}
  const prefix = (tail + continuation).slice(0, marker.length).toLowerCase()
  if (!marker.startsWith(prefix)) {return undefined}
  const before = text.slice(0, line)
  if (prefix.length <= 3 && !context?.truncated && (context?.earlierFence || before.includes('```'))) {return undefined}
  return before.trimEnd()
}

// A v2 marker may occupy its own (now empty) text slot. Keep the visible answer and split code contiguous.
export function replyRuns(message: AssistantMessage, legacy = message.interactiveReply) {
  if (legacy) {return interactiveParts(message.content)}
  if ((!message.bangentView && message.interactiveReply !== false) || message.content.length < 2) {return undefined}
  const parts = message.content.flatMap((part, index) => part.type === 'text' ? [{ index, text: part.text }] : [])
  if (parts.length < 2 || message.content.some(part => part.type === 'toolCall')) {return undefined}
  const text = parts.map(part => part.text).join('')
  if (!message.bangentView && !/```|~~~/.test(text)) {return undefined}
  return [{ first: parts[0].index, last: parts.at(-1)?.index ?? parts[0].index, text }]
}

type TextRun = { first: number; last: number; text: string }

/** Only a fence that is still open or splits its opening ticks continues into the next slot. */
function markdownRuns(parts: Array<TextRun>, joined: string) {
  const runs: Array<TextRun> = []
  let start = 0
  let end = 0
  let first: number | undefined
  let width = 0
  let ticks = 0
  let afterTicks = false
  for (const part of parts) {
    first ??= part.first
    for (const ch of part.text) {
      if (ch === '\n' || ch === '\r') {
        if (!width && ticks >= 3) {width = ticks}
        else if (ticks >= width) {width = 0}
        ticks = 0
        afterTicks = false
      } else if (ch === '`' && !afterTicks) {ticks++}
      else if (ch === ' ' || ch === '\t') {afterTicks ||= ticks > 0}
      else {
        afterTicks = true
        if (width || ch === '`') {ticks = 0}
      }
    }
    end += part.text.length
    const split = !afterTicks && ticks > 0 && ticks < 3 && joined.startsWith('`'.repeat(3 - ticks), end)
    const continues = width ? ticks < width : ticks >= 3 || split
    if (end < joined.length && continues) {continue}
    runs.push({ first, last: part.last, text: joined.slice(start, end) })
    start = end
    first = undefined
    width = 0
    ticks = 0
    afterTicks = false
  }
  return runs.length === parts.length ? null : runs
}

/** Join split fences for Markdown and the interactive envelope, keeping unrelated text slots separate. */
export function interactiveParts(content: AssistantMessage['content']) {
  if (content.length < 2) {return undefined}
  const parts: Array<TextRun> = []
  for (const [index, part] of content.entries()) {
    if (part.type === 'text') {parts.push({ first: index, last: index, text: part.text })}
  }
  if (parts.length < 2) {return undefined}
  if (!parts.some(part => part.text.includes('`'))) {return null}
  const first = parts[0].first
  const last = parts.at(-1)?.last ?? first
  const joined = parts.map(part => part.text).join('')
  const original = interactiveAnswer(joined)
  // A fresh slot can begin an indented marker without a preceding newline. Only insert
  // a separator for this malformed envelope; never synthesize its required blank line.
  let offset = 0
  for (const { text: part } of parts) {
    const indent = part.search(/[^ \t]/)
    if (offset && indent >= 0 && part[indent] === '`' && (original === undefined || offset < original.length)) {
      const at = offset + indent
      const prefix = joined.slice(at, at + marker.length).toLowerCase()
      if (marker.startsWith(prefix) && !/[\r\n]/.test(joined[offset - 1])) {
        const text = `${joined.slice(0, offset)}\n${joined.slice(offset)}`
        if (interactiveAnswer(text) !== undefined) {return [{ text, first, last }]}
      }
    }
    offset += part.length
  }
  if (original !== undefined) {return [{ text: joined, first, last }]}
  return joined.includes('```') ? markdownRuns(parts, joined) : null
}
