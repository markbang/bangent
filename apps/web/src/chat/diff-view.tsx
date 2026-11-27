import { Dialog } from '@bangent/ui'
import { breakpoint, color, space, type } from '@bangent/ui/tokens.stylex'
import * as stylex from '@stylexjs/stylex'
import { useEffect, useState } from 'react'

export const diffPreviewLines = { desktop: 30, compact: 8 } as const

const compactQuery = breakpoint.compact.replace(/^@media\s+/, '')

/** Preview length follows the viewport; SSR renders the desktop length. */
function usePreviewLines(): number {
  const [lines, setLines] = useState<number>(diffPreviewLines.desktop)
  useEffect(() => {
    const media = window.matchMedia(compactQuery)
    const update = () => setLines(media.matches ? diffPreviewLines.compact : diffPreviewLines.desktop)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  return lines
}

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

function DiffLines({ lines, testId }: { lines: readonly string[]; testId?: string }) {
  return (
    <pre data-testid={testId} {...stylex.props(styles.pre)}>
      {lines.map((line, index) => (
        <span key={index} {...stylex.props(styles.line, lineStyle(line))}>
          {line || ' '}
        </span>
      ))}
    </pre>
  )
}

export function DiffView({ diff, title }: DiffViewProps) {
  const previewLines = usePreviewLines()
  const lines = diff.split('\n')
  const truncated = lines.length > previewLines
  return (
    <div {...stylex.props(styles.root)}>
      <DiffLines lines={truncated ? lines.slice(0, previewLines) : lines} testId="diff-preview" />
      {truncated ? (
        <Dialog
          wide
          triggerVariant="text"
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
