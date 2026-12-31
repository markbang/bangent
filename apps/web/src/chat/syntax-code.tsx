import { color } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { common, createLowlight } from 'lowlight'
import type { ReactNode } from 'react'

const syntax = createLowlight(common)
type Token = ReturnType<typeof syntax.highlight>['children'][number]

const styles = create({
  keyword: { color: color.chart4 },
  name: { color: color.iris },
  value: { color: color.chart2 },
  comment: { color: color.ink3 },
})

function tokenStyle(scope: unknown) {
  switch (scope) {
    case 'hljs-keyword':
    case 'hljs-literal':
    case 'hljs-meta': return styles.keyword
    case 'hljs-title':
    case 'hljs-name':
    case 'hljs-attr': return styles.name
    case 'hljs-string':
    case 'hljs-number':
    case 'hljs-type':
    case 'hljs-built_in': return styles.value
    case 'hljs-comment': return styles.comment
    default: return null
  }
}

function renderToken(node: Token, index: number): ReactNode {
  if (node.type === 'text') {return node.value}
  if (node.type !== 'element') {return null}
  const classes = node.properties.className
  const style = Array.isArray(classes) && tokenStyle(classes[0])
  return <span key={index} {...props(style)}>{node.children.map(renderToken)}</span>
}

export default function SyntaxCode({ code, language }: { code: string; language: string }): ReactNode {
  if (!syntax.registered(language)) {return code}
  try {
    return syntax.highlight(language, code).children.map(renderToken)
  } catch {
    return code
  }
}
