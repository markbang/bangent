import { parseViewProgram } from '../../packages/protocol/src/view-program'
import type { ViewCapability, ViewNode } from '../../packages/protocol/src/view-program'
import { marker, program } from './browser-events'
import type { Message } from './text'

const close = '⟪/view⟫'
const opening = /^⟪[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}:view⟫(?=\r?\n<program>\r?\n⟪\/view⟫\r?$)/gm

function systemMarker(messages: Array<Message>) {
  let found: string | undefined
  for (const { role, content } of messages) {
    if (role !== 'system') {continue}
    for (const block of typeof content === 'string' ? [content] : content.map(part => part.text)) {
      for (const [match] of block.matchAll(opening)) {
        if (found) {return}
        found = match
      }
    }
  }
  return found
}

export type ReplyOutcome = Partial<Record<ViewNode['kind'], number>> & {
  envelope: 'unknown' | 'absent' | 'delimiter-mismatch' | 'line-mismatch' | 'lines'
  compile: 'unknown' | 'rejected' | ViewCapability
  fields?: number
}

// Observe the matched text, not intent or agent acceptance. Only the protocol compiler identifies components.
export function replyProbe(messages: Array<Message>) {
  const open = systemMarker(messages)
  return (text: string): ReplyOutcome => {
    const uncertain = { envelope: 'unknown', compile: 'unknown' } as const
    if (!open) {return uncertain}
    const start = text.indexOf(open), end = text.indexOf(close)
    if (start < 0 && end < 0 && !/:view⟫/i.test(text)) {
      return marker.test(text) || program.test(text) ? uncertain : { ...uncertain, envelope: 'absent' }
    }
    if (start < 0 || end < start || start !== text.lastIndexOf(open) || end !== text.lastIndexOf(close)) {
      return { ...uncertain, envelope: 'delimiter-mismatch' }
    }
    const body = text.slice(0, start)
    if (marker.test(body)) {return uncertain}
    const tail = text.slice(start + open.length).trimEnd().replaceAll('\r\n', '\n')
    if (!body.trim() || !body.endsWith('\n') || !tail.startsWith('\n') || !tail.endsWith(`\n${close}`)) {
      return { ...uncertain, envelope: 'line-mismatch' }
    }
    const source = tail.slice(1, -close.length - 1)
    if (source.startsWith('Replace(')) {return { ...uncertain, envelope: 'lines' }}
    const view = parseViewProgram(source, 'rich')
    if (!view) {return { envelope: 'lines', compile: 'rejected' }}
    const kinds: Partial<Record<ViewNode['kind'], number>> = {}
    function count(node: ViewNode) {
      kinds[node.kind] = (kinds[node.kind] ?? 0) + 1
      if ('children' in node) {node.children.forEach(count)}
    }
    count(view.root)
    return { envelope: 'lines', compile: view.capability, fields: view.fields.length, ...kinds }
  }
}
