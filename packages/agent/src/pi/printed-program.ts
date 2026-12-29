import { parseViewProgram } from '@bangent/protocol'

// A v2 program starts with a Col root followed by a field default. This is a stream hold, not authorization.
export const programStart = /^[ \t]*root[ \t]*=[ \t]*Col[ \t]*\([ \t]*\[[^\r\n]{1,512}\][ \t]*\)[ \t]*\r?\n[ \t]*\$(?=[a-z])/m
const introductionLimit = 64

// Empty string means bare assignments. Undefined means other material precedes the example.
function opening(prefix: string) {
  const head = prefix.trimEnd()
  const last = head.lastIndexOf('\n') + 1
  const match = /^[ \t]{0,3}(`{3,}|~{3,})([^`\r\n]*)$/.exec(head.slice(last))
  const lead = match ? head.slice(0, last) : prefix
  if (lead.length > introductionLimit || /[\r\n]|```|~~~/.test(lead.trim())) {return}
  return match?.[1] ?? ''
}

export function candidateStart(text: string) {
  const start = text.search(programStart)
  return start < 0 || opening(text.slice(0, start)) === undefined ? -1 : start
}

/** Parse the whole standalone answer, never a substring of a longer example or tutorial. */
export function standaloneCollection(text: string) {
  if (!text.includes('Collection')) {return false}
  const at = text.search(programStart)
  if (at < 0) {return false}
  const fence = opening(text.slice(0, at))
  if (fence === undefined) {return false}
  let program = text.slice(at).replaceAll('\r\n', '\n').trimEnd()
  if (fence) {
    const last = program.lastIndexOf('\n')
    const close = /^[ \t]{0,3}(`+|~+)$/.exec(program.slice(last + 1))?.[1]
    if (!close?.startsWith(fence)) {return false}
    program = program.slice(0, last).trimEnd()
  }
  return !!parseViewProgram(program)?.fields.some(field => field.kind === 'Collection')
}

export function pendingProgram(text: string) {
  const tail = /(?:^|[\r\n])[ \t]*(r[^\r\n]{0,511})(?:\r?\n[ \t]{0,512}\$?)?\r?$/.exec(text)
  if (!tail) {return text.length}
  const line = tail[1].replaceAll(/[ \t]/g, '')
  const start = 'root=Col(['
  return line.startsWith(start) || start.startsWith(line) ? tail.index + tail[0].indexOf('r') : text.length
}

export const listNotice = 'The list wasn’t displayed. You can enter one item per line.'
export const listNoticeFor = (chinese = false) => chinese ? '清单未显示，可直接逐行输入。' : listNotice
export const lineStart = { held: '', leading: true, first: true, fence: '' }

/** Keep a possible opening with the first code line. Ordinary code releases it as soon as that line diverges. */
export function programPrefix(text: string, { first, fence } = lineStart, interrupted = false) {
  let cut = text.length
  for (const match of text.matchAll(/^[ \t]{0,3}(`+|~+)([^\r\n]*)/gm)) {
    const [, ticks, rest] = match
    if (!rest && match.index + match[0].length === text.length && (ticks.length < 3 || (ticks !== fence && fence.startsWith(ticks)))) {
      cut = match.index
      break
    }
    if (fence) {
      if (ticks.startsWith(fence) && !rest.trim()) {fence = ''}
      continue
    }
    if (ticks.length < 3 || (ticks[0] === '`' && rest.includes('`'))) {continue}
    if (text.length - match.index <= 1024 && !text.slice(match.index + match[0].length).trim()) {
      cut = match.index
      break
    }
    fence = ticks
  }
  // A short introduction is indistinguishable from ordinary prose until the following line starts.
  if (first && cut <= introductionLimit && (!interrupted || cut < text.length || /[\r\n]/.test(text)) && !/[\r\n]/.test(text.slice(0, cut).trim())) {cut = 0}
  return { cut, fence }
}
