import { color, radius, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { parser, RuleType } from 'markdown-to-jsx/react'
import type { MarkdownToJSX } from 'markdown-to-jsx/react'
import { memo } from 'react'
import type { ReactNode } from 'react'

const styles = create({
  block: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: space.sm, minWidth: 0 },
  paragraph: { margin: 0, whiteSpace: 'pre-wrap' },
  heading: { margin: 0, fontSize: type.headingSize, fontWeight: type.headingWeight, lineHeight: type.headingLineHeight },
  quote: { margin: 0, paddingInlineStart: space.md, color: color.ink2 },
  list: { margin: 0, paddingInlineStart: '3ch' },
  code: { fontFamily: type.monoFont, fontSize: type.monoSize, lineHeight: type.monoLineHeight },
  snippet: {
    margin: 0, padding: space.md, minWidth: 0, backgroundColor: color.surface2,
    borderRadius: radius.sm, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
  },
})

export function Snippet({ text }: { text: string }) {
  return <pre {...props(styles.snippet, styles.code)}><code {...props(styles.code)}>{text}</code></pre>
}

// No chat links, generated IDs, renderer attributes, widgets or file previews in an answer document.
function format(nodes: Array<MarkdownToJSX.ASTNode>): ReactNode {
  return nodes.map((node, index) => {
    switch (node.type) {
      case RuleType.paragraph: return <p key={index} {...props(styles.paragraph)}>{format(node.children)}</p>
      case RuleType.heading: return <h4 key={index} {...props(styles.heading)}>{format(node.children)}</h4>
      case RuleType.text: return node.text
      case RuleType.textFormatted:
        if (node.tag === 'strong') {return <strong key={index}>{format(node.children)}</strong>}
        if (node.tag === 'em') {return <em key={index}>{format(node.children)}</em>}
        if (node.tag === 'del') {return <del key={index}>{format(node.children)}</del>}
        return format(node.children)
      case RuleType.breakLine: return <br key={index} />
      case RuleType.codeInline: return <code key={index} {...props(styles.code)}>{node.text}</code>
      case RuleType.codeBlock: return <Snippet key={index} text={node.text} />
      case RuleType.blockQuote: return <blockquote key={index} {...props(styles.quote)}>{format(node.children)}</blockquote>
      case RuleType.orderedList: case RuleType.unorderedList: {
        const List = node.type === RuleType.orderedList ? 'ol' : 'ul'
        return <List key={index} start={'start' in node ? node.start : undefined} {...props(styles.list)}>
          {node.items.map((item, i) => <li key={i}>{format(item)}</li>)}
        </List>
      }
      default: throw new Error('Unsupported formatting')
    }
  })
}

export const AnswerMarkdown = memo(function AnswerMarkdown({ text }: { text: string }) {
  let content
  try {
    const nodes = parser(text, { forceBlock: true, disableAutoLink: true, disableFrontmatter: true, disableParsingRawHTML: true })
    content = format(nodes)
  } catch {
    return <p {...props(styles.paragraph)}>{text}</p>
  }
  return <div {...props(styles.block)}>{content}</div>
})
