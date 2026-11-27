import { Dialog, Icon } from '@bangent/ui'
import { breakpoint, color, space, type } from '@bangent/ui/tokens.stylex'
import * as stylex from '@stylexjs/stylex'
import { useEffect, useState } from 'react'
import { diffPreview, diffPreviewLimits, type DiffPreviewLimit } from './diff-preview'

const compactQuery = breakpoint.compact.replace(/^@media\s+/, '')

/** Preview length follows the viewport; SSR renders the desktop length. */
function usePreviewLimit(): DiffPreviewLimit {
  const [limit, setLimit] = useState<DiffPreviewLimit>(diffPreviewLimits.desktop)
  useEffect(() => {
    const media = window.matchMedia(compactQuery)
    const update = () => setLimit(media.matches ? diffPreviewLimits.compact : diffPreviewLimits.desktop)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  return limit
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
  if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@') || line.startsWith('diff ') || line.startsWith('index ')) return styles.meta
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
  const limit = usePreviewLimit()
  const lines = diff.split('\n')
  const preview = diffPreview(lines, limit)
  const truncated = preview.truncated
  return (
    <div {...stylex.props(styles.root)}>
      <DiffLines lines={preview.lines} testId="diff-preview" />
      {truncated ? (
        <Dialog
          wide
          triggerVariant="text"
          triggerLabel="Open panel"
          trigger={
            <>
              <Icon name="arrow-up-right" />
              Open panel
            </>
          }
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
