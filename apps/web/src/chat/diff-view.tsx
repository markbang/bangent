import { Dialog } from '@bangent/ui'
import { color, space, type } from '@bangent/ui/tokens.stylex'
import * as stylex from '@stylexjs/stylex'

export const diffPreviewLines = 30

export interface DiffViewProps {
  diff: string
  title: string
}

const styles = stylex.create({
  root: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: space.sm,
    minWidth: 0,
  },
  pre: {
    boxSizing: 'border-box',
    width: '100%',
    maxWidth: '100%',
    margin: 0,
    overflowX: 'auto',
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    lineHeight: type.monoLineHeight,
    color: color.ink,
  },
  line: {
    display: 'block',
  },
  added: { color: color.ok },
  removed: { color: color.bad },
  meta: { color: color.ink3 },
})

function lineStyle(line: string) {
  if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@') || line.startsWith('diff ')) return styles.meta
  if (line.startsWith('+')) return styles.added
  if (line.startsWith('-')) return styles.removed
  return null
}

function DiffLines({ lines }: { lines: readonly string[] }) {
  return (
    <pre {...stylex.props(styles.pre)}>
      {lines.map((line, index) => (
        <span key={index} {...stylex.props(styles.line, lineStyle(line))}>
          {line || ' '}
        </span>
      ))}
    </pre>
  )
}

export function DiffView({ diff, title }: DiffViewProps) {
  const lines = diff.split('\n')
  const truncated = lines.length > diffPreviewLines
  return (
    <div {...stylex.props(styles.root)}>
      <DiffLines lines={truncated ? lines.slice(0, diffPreviewLines) : lines} />
      {truncated ? (
        <Dialog
          wide
          triggerLabel="Open panel"
          title={title}
          closeLabel="Close"
          testIds={{ trigger: 'diff-open', popup: 'diff-panel', close: 'diff-close' }}
        >
          <DiffLines lines={lines} />
        </Dialog>
      ) : null}
    </div>
  )
}
