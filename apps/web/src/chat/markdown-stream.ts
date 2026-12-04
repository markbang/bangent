type FenceOpen = {
  char: '`' | '~'
  length: number
  language: string
  lineIndex: number
}

export interface StreamingFenceAnalysis {
  /** Normalized markdown with any unclosed trailing fence closed so block structure never jumps. */
  text: string
  /** True when the raw input ended inside an unclosed fenced code block. */
  hasUnclosedFence: boolean
  /** Language tag of the trailing unclosed fence, if present. */
  unclosedLanguage: string | undefined
  /** True when a trailing partial closing fence was suppressed while streaming. */
  strippedPartialClose: boolean
}

function parseFenceOpen(line: string, lineIndex: number): FenceOpen | null {
  let indent = 0
  while (indent < line.length && indent < 3 && line[indent] === ' ') {indent++}
  if (indent >= line.length) {return null}
  const ch = line[indent]
  if (ch !== '`' && ch !== '~') {return null}
  let len = 0
  while (indent + len < line.length && line[indent + len] === ch) {len++}
  if (len < 3) {return null}
  const rest = line.slice(indent + len)
  if (ch === '`' && rest.includes('`')) {return null}
  const language = rest.trim().split(/\s+/, 1)[0] ?? ''
  return { char: ch, length: len, language, lineIndex }
}

function isFenceClose(line: string, open: FenceOpen): boolean {
  let indent = 0
  while (indent < line.length && indent < 3 && line[indent] === ' ') {indent++}
  let len = 0
  while (indent + len < line.length && line[indent + len] === open.char) {len++}
  if (len < open.length) {return false}
  for (let i = indent + len; i < line.length; i++) {
    if (line[i] !== ' ' && line[i] !== '\t') {return false}
  }
  return true
}

function isPartialFenceClose(line: string, open: FenceOpen): boolean {
  let indent = 0
  while (indent < line.length && indent < 3 && line[indent] === ' ') {indent++}
  let len = 0
  while (indent + len < line.length && line[indent + len] === open.char) {len++}
  const maxPartial = Math.min(open.length, 3)
  if (len < 1 || len >= maxPartial) {return false}
  return indent + len === line.length
}

/**
 * Stabilizes markdown containing an unclosed fenced code block during streaming so the
 * code block renders in its final container from the first line and never flickers or
 * jumps height when the closing fence arrives chunk by chunk.
 */
export function analyzeStreamingMarkdown(source: string, streaming: boolean): StreamingFenceAnalysis {
  if (source.length === 0) {
    return { text: source, hasUnclosedFence: false, unclosedLanguage: undefined, strippedPartialClose: false }
  }
  const normalized = source.includes('\r') ? source.replaceAll('\r\n', '\n').replaceAll('\r', '\n') : source
  const lines = normalized.split('\n')
  let open: FenceOpen | null = null

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (open === null) {
      open = parseFenceOpen(line, i)
    } else if (isFenceClose(line, open)) {
      open = null
    }
  }

  if (open === null) {
    return {
      text: normalized,
      hasUnclosedFence: false,
      unclosedLanguage: undefined,
      strippedPartialClose: false,
    }
  }

  const outLines = [...lines]
  let strippedPartialClose = false
  const trailing = outLines.at(-1)
  if (streaming && outLines.length > open.lineIndex + 1 && trailing !== undefined && isPartialFenceClose(trailing, open)) {
    outLines.pop()
    strippedPartialClose = true
  }

  const closingFence = open.char.repeat(open.length)
  if (outLines.length > open.lineIndex + 1 && outLines.at(-1) === '') {
    outLines[outLines.length - 1] = closingFence
  } else {
    outLines.push(closingFence)
  }

  return {
    text: outLines.join('\n'),
    hasUnclosedFence: true,
    unclosedLanguage: open.language || undefined,
    strippedPartialClose,
  }
}
