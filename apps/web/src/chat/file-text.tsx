import { color, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { lazy, memo, Suspense } from 'react'
import { AnswerMarkdown } from './answer-markdown'

const SyntaxCode = lazy(() => import('./syntax-code'))
const styles = create({
  code: { display: 'flex', margin: 0, fontFamily: type.monoFont, fontSize: type.monoSize, lineHeight: type.monoLineHeight, whiteSpace: 'pre', tabSize: 2 },
  gutter: { color: color.ink3, textAlign: 'end', paddingInlineEnd: space.lg, userSelect: 'none', '::before': { content: 'attr(data-lines)' } },
  prose: { marginInline: 'auto', maxWidth: '72ch', overflowWrap: 'anywhere' },
  table: { borderCollapse: 'collapse', fontSize: type.controlSize, fontVariantNumeric: 'tabular-nums' },
  cell: { textAlign: 'start', whiteSpace: 'pre', paddingBlock: space.xs, paddingInline: space.sm },
  stripe: { backgroundColor: color.surface2 },
})

// A small read-only table. Fall back to exact source on malformed quoting or oversized grids.
function csv(text: string) {
  const rows: Array<Array<string>> = []
  let row: Array<string> = []
  let field = ''
  let quoted = false
  let closed = false
  for (let i = 0; i <= text.length; i++) {
    const char = text[i]
    if (quoted) {
      if (char !== '"') {field += char}
      else if (text[i + 1] === '"') {field += '"'; i++}
      else {quoted = false; closed = true}
    } else if (char === ',' || char === '\n' || char === '\r' || char === undefined) {
      if (char === undefined && !field && !row.length && !closed) {break}
      row.push(field)
      if (row.length > 100) {return}
      field = ''
      closed = false
      if (char !== ',') {
        if (char === '\r' && text[i + 1] === '\n') {i++}
        rows.push(row)
        if (rows.length > 500) {return}
        row = []
      }
    } else if (closed) {return}
    else if (char === '"' && !field) {quoted = true}
    else {field += char}
  }
  return quoted || !rows.length ? undefined : rows
}

export function formattedFile(path: string) {
  return /\.(?:md|markdown|html?|csv|json)$/i.test(path)
}

export const FileText = memo(function FileText({ path, text, source }: { path: string; text: string; source: boolean }) {
  const language = path.split('.').at(-1)?.toLowerCase() ?? ''
  let code = text
  if (!source && text.length < 100_000) {
    if (language === 'md' || language === 'markdown') {return <article {...props(styles.prose)}><AnswerMarkdown text={text} /></article>}
    if (language === 'csv') {
      const rows = csv(text)
      if (rows) {return <table {...props(styles.table)}><tbody>{rows.map((row, i) => <tr key={i} {...props(i % 2 === 0 && styles.stripe)}>
        {row.map((value, j) => <td key={j} {...props(styles.cell)}>{value}</td>)}
      </tr>)}</tbody></table>}
    }
    if (language === 'json') {
      try {code = JSON.stringify(JSON.parse(text), null, 2)} catch { /* Leave incomplete JSON readable. */ }
    }
  }
  const highlight = code.length <= 64_000 && /^(js|jsx|ts|tsx|css|json|html|xml|py|sh|bash|go|java|rs|c|cpp|diff|sql|yaml|yml|md)$/.test(language)
  const lines = highlight ? code.split('\n').map((_, index) => index + 1).join('\n') : ''
  return <pre {...props(styles.code)}>
    {lines && <span aria-hidden="true" data-lines={lines} {...props(styles.gutter)} />}
    <span>{highlight ? <Suspense fallback={code}><SyntaxCode language={language} code={code} /></Suspense> : code}</span>
  </pre>
})
