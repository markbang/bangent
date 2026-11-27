import { IconButton } from '@bangent/ui'
import { color, space, type } from '@bangent/ui/tokens.stylex'
import * as stylex from '@stylexjs/stylex'
import type { ReactNode } from 'react'
import { DiffView } from './diff-view'
import { toolDiff, toolOutputText, type ToolPart } from './tool-groups'

const styles = stylex.create({
  root: {
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr) auto',
    alignItems: 'start',
    gap: space.sm,
    minWidth: 0,
  },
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

function copy(text: string) {
  try {
    void navigator.clipboard.writeText(text).catch((error: unknown) => console.warn('Copying the output failed', error))
  } catch (error) {
    console.warn('The clipboard is unavailable', error)
  }
}

function Copyable({ text, children }: { text: string; children: ReactNode }) {
  return (
    <div {...stylex.props(styles.root)}>
      {children}
      <IconButton data-testid="tool-copy" label="Copy output" name="copy" onClick={() => copy(text)} />
    </div>
  )
}

export function ToolOutput({ part, title }: { part: ToolPart; title: string }) {
  if (part.state === 'output-error') {
    const error = part.errorText
    const body = <pre {...stylex.props(styles.text, styles.error)}>{error}</pre>
    return error ? <Copyable text={error}>{body}</Copyable> : body
  }
  if (part.state !== 'output-available') return null
  const diff = toolDiff(part)
  if (diff !== undefined) {
    return (
      <Copyable text={diff}>
        <DiffView diff={diff} title={title} />
      </Copyable>
    )
  }
  const text = toolOutputText(part.output)
  return text ? (
    <Copyable text={text}>
      <pre {...stylex.props(styles.text)}>{text}</pre>
    </Copyable>
  ) : null
}
