const maxWords = 8

const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u
const cjkPunctuation = /[　-〿！-／：-＠［-｀｛-･…“”‘’]/u

/**
 * The first eight words of `text`, with `…` when more follow. A word is one CJK character or a run
 * of other non-space characters; CJK punctuation separates words. Blank text has no title.
 */
export function makeSessionTitle(text: string): string | null {
  const normalized = text.replace(/\s+/g, ' ').trim()
  if (normalized === '') return null
  let words = 0
  let inRun = false
  let index = 0
  let wordEnd = 0
  for (const char of normalized) {
    const separator = char === ' ' || cjkPunctuation.test(char)
    const single = !separator && cjk.test(char)
    const starts = single || (!separator && !inRun)
    if (starts) {
      if (words === maxWords) return `${normalized.slice(0, wordEnd).trimEnd()}…`
      words += 1
    }
    inRun = !separator && !single
    index += char.length
    if (!separator) wordEnd = index
  }
  return normalized
}
