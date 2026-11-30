const maxWords = 8
const fallbackLength = 40
const lastResortTitle = 'Message'
const untitledTitle = 'Untitled'

const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u
const cjkPunctuation = /[　-〿！-／：-＠［-｀｛-･…“”‘’]/u

/**
 * The first eight words of `text`, with `…` when more follow. A word is one CJK character or a run
 * of other non-space characters; CJK punctuation separates words. Blank text has no title.
 */
export function makeSessionTitle(text: string): string | null {
  const normalized = normalizeTitleText(text)
  if (normalized === '') {return null}
  let words = 0
  let inRun = false
  let index = 0
  let wordEnd = 0
  for (const char of normalized) {
    const separator = char === ' ' || cjkPunctuation.test(char)
    const single = !separator && cjk.test(char)
    const starts = single || (!separator && !inRun)
    if (starts) {
      if (words === maxWords) {return `${normalized.slice(0, wordEnd).trimEnd()}…`}
      words += 1
    }
    inRun = !separator && !single
    index += char.length
    if (!separator) {wordEnd = index}
  }
  return normalized
}

function normalizeTitleText(text: string): string {
  return text.replaceAll(/\s+/g, ' ').trim()
}

/** The first 40 code points of `text` after whitespace normalization. Blank text has no title. */
export function fallbackSessionTitle(text: string): string | null {
  const normalized = normalizeTitleText(text)
  if (normalized === '') {return null}
  return Array.from(normalized).slice(0, fallbackLength).join('').trimEnd()
}

type TitleSourcePart = { type?: unknown; text?: unknown; filename?: unknown }
type TitleSourceMessage = { role?: unknown; parts?: unknown }

/**
 * A title from the first user message (else the first message): its text, else its first file name,
 * else `Message`. Never exactly `Untitled`, which is reserved for sessions without messages.
 */
export function fallbackTitleFromMessages(messages: ReadonlyArray<TitleSourceMessage>): string {
  const title = firstMessageTitle(messages)
  return title === untitledTitle ? lastResortTitle : title
}

function isPart(part: unknown): part is TitleSourcePart {
  return part !== null && typeof part === 'object'
}

function firstMessageTitle(messages: ReadonlyArray<TitleSourceMessage>): string {
  const source = messages.find((message) => message.role === 'user') ?? messages[0]
  const parts: ReadonlyArray<unknown> = Array.isArray(source?.parts) ? source.parts : []
  const textParts: Array<string> = []
  for (const part of parts) {
    if (isPart(part) && part.type === 'text' && typeof part.text === 'string') {textParts.push(part.text)}
  }
  const text = textParts.join(' ')
  const fromText = fallbackSessionTitle(text)
  if (fromText !== null) {return fromText}
  for (const part of parts) {
    if (!isPart(part) || part.type !== 'file' || typeof part.filename !== 'string') {continue}
    const fromFile = fallbackSessionTitle(part.filename)
    if (fromFile !== null) {return fromFile}
  }
  return lastResortTitle
}

/** The fallback title for a stored `messages` JSON column; `null` when it is invalid or empty. */
export function fallbackTitleFromJson(raw: unknown): string | null {
  if (typeof raw !== 'string') {return null}
  let messages: unknown
  try {
    messages = JSON.parse(raw)
  } catch {
    return null
  }
  if (!Array.isArray(messages) || messages.length === 0) {return null}
  return fallbackTitleFromMessages(messages.filter((message): message is TitleSourceMessage => typeof message === 'object' && message !== null))
}
