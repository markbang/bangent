import { IconButton } from '@bangent/ui'
import { color, space, type } from '@bangent/ui/tokens.stylex'
import * as stylex from '@stylexjs/stylex'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { DiffView } from './diff-view'
import { stepDiff, stepOutputText, stepTarget, type ToolStep } from './transcript'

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
    maxHeight: '60dvh',
    overflow: 'auto',
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    lineHeight: type.monoLineHeight,
    color: color.ink2,
  },
  error: { color: color.bad },
})

function Copyable({ text, children }: { text: string; children: ReactNode }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const copy = () => {
    const settle = () => {
      setCopied(true)
      clearTimeout(timer.current)
      timer.current = setTimeout(() => setCopied(false), 1500)
    }
    try {
      void navigator.clipboard.writeText(text).then(settle).catch((error: unknown) => console.warn('Copying the output failed', error))
    } catch (error) {
      console.warn('The clipboard is unavailable', error)
    }
  }
  return (
    <div {...stylex.props(styles.root)}>
      {children}
      <IconButton data-testid="tool-copy" active={copied} label={copied ? 'Copied' : 'Copy output'} name={copied ? 'check' : 'copy'} onClick={copy} />
    </div>
  )
}

/** What a tool call returned: an edit's diff with its signs, else the text Pi gave the model. */
export function ToolOutput({ step }: { step: ToolStep }) {
  const diff = step.status === 'done' ? stepDiff(step) : undefined
  if (diff !== undefined) {
    return (
      <Copyable text={diff}>
        <DiffView diff={diff} title={stepTarget(step) ?? step.name} />
      </Copyable>
    )
  }
  const text = stepOutputText(step)
  if (!text) return null
  return (
    <Copyable text={text}>
      <pre {...stylex.props(styles.text, step.status === 'failed' && styles.error)}>{text}</pre>
    </Copyable>
  )
}
