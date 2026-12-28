import { parseViewProgram } from '@bangent/protocol'

// A v2 program starts with a Col root followed by a field default. This is a stream hold, not authorization.
export const programStart = /^[ \t]*root[ \t]*=[ \t]*Col[ \t]*\([ \t]*\[[^\r\n]{1,512}\][ \t]*\)[ \t]*\r?\n[ \t]*\$/m

/** Check a complete run of assignments. Similar names, fences and incomplete examples are not enough. */
export function containsCollection(text: string) {
  if (!text.includes('Collection') || !programStart.test(text)) {return false}
  const lines = text.split(/\r?\n/)
  for (const [start, line] of lines.entries()) {
    if (!/^ *root *=/.test(line)) {continue}
    let end = start + 1
    while (end < lines.length && /^ *(?!root *=)\$?[a-z]\w{0,31} *=/.test(lines[end])) {end++}
    const program = lines.slice(start, end).join('\n')
    if (parseViewProgram(program)?.fields.some(field => field.kind === 'Collection')) {return true}
  }
  return false
}

export function pendingProgram(text: string) {
  const tail = /(?:^|[\r\n])[ \t]*(r[^\r\n]{0,511})(?:\r?\n[ \t]{0,512})?\r?$/.exec(text)
  if (!tail) {return text.length}
  const line = tail[1].replaceAll(/[ \t]/g, '')
  const start = 'root=Col(['
  return line.startsWith(start) || start.startsWith(line) ? tail.index + tail[0].indexOf('r') : text.length
}

export const listNotice = 'The list wasn’t displayed. You can enter one item per line.'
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
  if (first && cut <= 64 && (!interrupted || cut < text.length || /[\r\n]/.test(text)) && /^[^\r\n]*\s*$/.test(text.slice(0, cut))) {cut = 0}
  return { cut, fence }
}
