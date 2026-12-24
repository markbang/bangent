import type { AgentMessage, AssistantMessage } from './pi'

/** Both the Pi prompt and replay require a request for controls, not a language tag alone. */
export function wantsInteractiveReply(prompt: string) {
  if (prompt.length > 4096 || /```|~~~|openui-live|示例|代码|语法|围栏|解释|介绍|什么是|不要|无需|不需要|纯文本|命令行|组件|编程|实现|\b(?:code|syntax|fences?|examples?|explain|describe|what is|plain text|without|not|no|don't|cli|component|implement|settings form)\b/i.test(prompt)) {return false}
  return /可交互|交互式|(?:可以?|能)勾选|可编辑|实时重算|实时计算|自动重算|联动计算|(?:能|可以?)(?:调整|修改|改)(?:总?预算|人数)|\b(?:interactive|checkable|tickable|editable|recalculat(?:e|es|ing)\s+(?:live|instantly|automatically)|check off|tick off)\b/i.test(prompt)
}

/** Undefined means this record continues the same turn. */
export function interactiveIntent(message: AgentMessage) {
  if (message.role === 'assistant' || message.role === 'toolResult' || message.role === 'system' || (message.role === 'custom' && !message.display)) {return undefined}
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

/** Preserve source offsets for search. Hide even the first backtick of a possible control block. */
export function interactiveAnswer(text: string, atEnd = true, continuation = '') {
  if (!text.includes('`')) {return undefined}
  const at = /^[ \t]*```openui-live/im.exec(text)?.index
  if (at !== undefined) {return text.slice(0, at).trimEnd()}
  if (!atEnd) {return undefined}
  const line = Math.max(text.lastIndexOf('\n'), text.lastIndexOf('\r')) + 1
  if (text.length - line > marker.length + 3) {return undefined}
  const tail = text.slice(line).trimStart()
  if (!tail || !marker.startsWith((tail + continuation).slice(0, marker.length).toLowerCase())) {return undefined}
  const before = text.slice(0, line)
  if (before.includes('```')) {return undefined}
  return before.trimEnd()
}

/** A split reply can break inside the tag. Undefined is a single slot, null keeps ordinary Markdown slots intact. */
export function interactiveParts(content: AssistantMessage['content']) {
  if (content.length < 2) {return undefined}
  const parts: Array<string> = []
  let first = -1
  let last = -1
  for (const [index, part] of content.entries()) {
    if (part.type !== 'text') {continue}
    if (first < 0) {first = index}
    last = index
    parts.push(part.text)
  }
  if (parts.length < 2) {return undefined}
  if (!parts.some(text => text.includes('`'))) {return null}
  const joined = parts.join('')
  if (interactiveAnswer(joined) !== undefined) {return { text: joined, first, last }}
  // A fresh text slot can also start the marker without a newline in the previous slot.
  let offset = 0
  for (const part of parts) {
    if (offset && part.startsWith('`') && marker.startsWith(joined.slice(offset, offset + marker.length).toLowerCase())) {
      const text = `${joined.slice(0, offset)}\n${joined.slice(offset)}`
      if (interactiveAnswer(text) !== undefined) {return { text, first, last }}
    }
    offset += part.length
  }
  return null
}
