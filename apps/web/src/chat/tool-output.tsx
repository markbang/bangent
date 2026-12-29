import { IconButton } from '@bangent/ui'
import { color, radius, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { warn } from '../warn'
import { useI18n } from '../i18n/locale'
import { DiffView } from './diff-view'
import { ToolImage } from './file-preview'
import { stepDiff, stepOutputText, stepTarget } from './transcript';
import type { ToolStep } from './transcript';
import { HighlightedText } from './transcript-search-context'

const styles = create({
  root: {
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr) auto',
    alignItems: 'start',
    gap: space.sm,
    minWidth: 0,
  },
  text: {
    margin: 0,
    paddingBlock: space.sm,
    paddingInline: space.md,
    backgroundColor: color.surface2,
    borderRadius: radius.sm,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    lineHeight: type.monoLineHeight,
    color: color.ink,
  },
  scrollable: { maxHeight: '60dvh', overflow: 'auto', whiteSpace: 'pre', overflowWrap: 'normal' },
  error: { color: color.bad, backgroundColor: color.surface },
  stack: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: space.sm, minWidth: 0 },
})

function Copyable({ text, children }: { text: string; children: ReactNode }) {
  const { t } = useI18n()
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const settle = () => {
    setCopied(true)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setCopied(false), 1500)
  }
  const copy = () => {
    try {
      void navigator.clipboard.writeText(text).then(settle).catch((error: unknown) => warn('Copying the output failed', error))
    } catch (error) {
      warn('The clipboard is unavailable', error)
    }
  }
  return (
    <div {...props(styles.root)}>
      {children}
      <IconButton data-testid="tool-copy" active={copied} label={copied ? t('files.copied') : t('files.copyOutput')} name={copied ? 'check' : 'copy'} onClick={copy} />
    </div>
  )
}

/** What a tool call returned: an edit's diff with its signs, else the text Pi gave the model. */
export function ToolOutput({ step, scrollable, blockId }: { step: ToolStep; scrollable: boolean; blockId?: string }) {
  const { t } = useI18n()
  const diff = step.status === 'done' ? stepDiff(step) : undefined
  if (diff !== undefined) {
    return (
      <Copyable text={diff}>
        <DiffView
          diff={diff}
          title={stepTarget(step) ?? step.name}
          {...(blockId !== undefined && { searchTarget: { blockId, stepId: step.id } })}
        />
      </Copyable>
    )
  }
  const text = stepOutputText(step)
  const images = (step.output?.content ?? []).flatMap((item) => (item.type === 'image' ? [item] : []))
  return (
    <div {...props(styles.stack)}>
      {text ? (
        <Copyable text={text}>
          <pre {...props(styles.text, scrollable && styles.scrollable, step.status === 'failed' && styles.error)}>
            {blockId !== undefined ? <HighlightedText text={text} scopeId={blockId} slot={`tool-output:${step.id}`} /> : text}
          </pre>
        </Copyable>
      ) : null}
      {images.map((image, index) => <ToolImage key={index} image={image} label={t('files.image', { label: stepTarget(step) ?? step.name, index: index + 1 })} />)}
    </div>
  )
}
