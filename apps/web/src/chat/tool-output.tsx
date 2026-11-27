import { color, type } from '@bangent/ui/tokens.stylex'
import * as stylex from '@stylexjs/stylex'
import { DiffView } from './diff-view'
import { toolDiff, toolOutputText, type ToolPart } from './tool-groups'

const styles = stylex.create({
  text: {
    margin: 0,
    overflowX: 'auto',
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    lineHeight: type.monoLineHeight,
    color: color.ink2,
  },
  error: { color: color.bad },
})

export function ToolOutput({ part, title }: { part: ToolPart; title: string }) {
  if (part.state === 'output-error') return <pre {...stylex.props(styles.text, styles.error)}>{part.errorText}</pre>
  if (part.state !== 'output-available') return null
  const diff = toolDiff(part)
  if (diff !== undefined) return <DiffView diff={diff} title={title} />
  const text = toolOutputText(part.output)
  return text ? <pre {...stylex.props(styles.text)}>{text}</pre> : null
}
