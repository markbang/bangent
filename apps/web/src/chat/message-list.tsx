import { Button, Disclosure } from '@bangent/ui'
import { breakpoint, color, radius, size, space, type } from '@bangent/ui/tokens.stylex'
import type { SessionView } from '@bangent/sdk'
import { create, props } from '@stylexjs/stylex'
import { useMemo, useState } from 'react'
import { BrandMark } from '../brand-mark'
import { useI18n } from '../i18n/locale'
import type { Submission } from './use-submissions'
import { ReplyText } from './reply-text'
import { ToolTrace } from './tool-trace'
import { blocksOf, formatDuration } from './transcript';
import type { Block } from './transcript';
import { formatCost, formatTokens } from './usage'

const styles = create({
  list: {
    display: 'flex',
    flexDirection: 'column',
    gap: space.sm,
    margin: 0,
    padding: 0,
    listStyle: 'none',
    minWidth: 0,
  },
  user: {
    alignSelf: 'flex-end',
    maxWidth: { default: 'min(85%, 64ch)', [breakpoint.compact]: '92%' },
    minWidth: 0,
    marginBlockStart: { default: space.xl, ':first-child': 0 },
    marginBlockEnd: space.sm,
    paddingBlock: space.md,
    paddingInline: space.lg,
    borderRadius: radius.lg,
    borderEndEndRadius: radius.sm,
    backgroundColor: color.surface2,
    textAlign: 'start',
  },
  assistant: {
    display: 'grid',
    gridTemplateColumns: { default: `${size.markSmall} minmax(0, 1fr)`, [breakpoint.stack]: 'minmax(0, 1fr)' },
    alignItems: 'start',
    columnGap: space.sm,
    minWidth: 0,
  },
  mark: {
    display: { default: 'block', [breakpoint.stack]: 'none' },
    paddingTop: space.xs,
  },
  markAtSummary: { paddingTop: { default: space.sm, [breakpoint.compact]: space.md } },
  content: { gridColumn: { default: 2, [breakpoint.stack]: 1 }, minWidth: 0 },
  text: {
    margin: 0,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    fontSize: type.bodySize,
    lineHeight: type.bodyLineHeight,
  },
  images: { display: 'flex', flexWrap: 'wrap', gap: space.sm, marginBlockStart: space.sm },
  image: { display: 'block', maxWidth: '12rem', maxHeight: '8rem', borderRadius: radius.sm, objectFit: 'contain' },
  mono: {
    margin: 0,
    minWidth: 0,
    maxHeight: '40dvh',
    overflow: 'auto',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    lineHeight: type.monoLineHeight,
    color: color.ink2,
  },
  command: { color: color.ink },
  caption: {
    margin: 0,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink3,
    overflowWrap: 'anywhere',
  },
  error: { color: color.bad },
  metrics: {
    margin: 0,
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    lineHeight: type.monoLineHeight,
    color: color.ink3,
    fontVariantNumeric: 'tabular-nums',
  },
  summary: {
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink3,
  },
})

function Collapsed({ label, text, testId }: { label: string; text: string; testId: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div data-testid={testId}>
      <Disclosure open={open} onOpenChange={setOpen} trigger={<span {...props(styles.summary)}>{label}</span>}>
        <pre {...props(styles.mono)}>{text}</pre>
      </Disclosure>
    </div>
  )
}

function AssistantBlock({ block, last, running }: { block: Exclude<Block, { kind: 'user' }>; last: boolean; running: boolean }) {
  const { t } = useI18n()
  switch (block.kind) {
    case 'text':
      return <ReplyText text={block.text} streaming={block.streaming} />
    case 'trace':
      return <ToolTrace items={block.items} pending={running && last} />
    case 'bash':
      return (
        <div data-testid="bash-run">
          <pre {...props(styles.mono)}>
            <span {...props(styles.command)}>$ {block.command}</span>
            {block.output ? `\n${block.output.replace(/\n$/, '')}` : ''}
          </pre>
          {block.running ? null : block.cancelled || (block.exitCode !== undefined && block.exitCode !== 0) ? (
            <p {...props(styles.caption, styles.error)}>{block.cancelled ? t('transcript.cancelled') : t('transcript.exit', { code: block.exitCode ?? 0 })}</p>
          ) : null}
        </div>
      )
    case 'summary':
      return <Collapsed testId="summary" label={block.title} text={block.text} />
    case 'note':
      return (
        <p data-testid={block.tone === 'error' ? 'reply-error' : 'reply-note'} {...props(styles.caption, block.tone === 'error' && styles.error)}>
          {block.text}
        </p>
      )
    case 'metrics': {
      const parts = [
        block.metrics.durationMs === undefined ? undefined : formatDuration(block.metrics.durationMs),
        block.metrics.tokens === undefined ? undefined : t('compose.tokens', { tokens: formatTokens(block.metrics.tokens) }),
        block.metrics.cost !== undefined && block.metrics.cost > 0 ? formatCost(block.metrics.cost) : undefined,
      ].filter((part): part is string => part !== undefined)
      return <p data-testid="turn-metrics" {...props(styles.metrics)}>{parts.join(' · ')}</p>
    }
  }
}

export function SharedTranscript({ messages, userLabel }: { messages: ReadonlyArray<{ role: 'user' | 'assistant'; text: string }>; userLabel: string }) {
  const { t } = useI18n()
  return <ol {...props(styles.list)}>{messages.map(({ role, text }, i) => role === 'user'
    ? <li key={i} aria-label={userLabel} {...props(styles.user)}><p {...props(styles.text)}>{text}</p></li>
    : <li key={i} aria-label={t('common.bangent')} {...props(styles.assistant)}><span {...props(styles.mark)}><BrandMark size="small" /></span>
      <div {...props(styles.content)}><ReplyText text={text} streaming={i === messages.length - 1} /></div></li>)}
  </ol>
}

export function MessageList({ view, pending = [], retry }: { view: SessionView; pending?: ReadonlyArray<Submission>; retry?: (item: Submission) => void }) {
  const { t } = useI18n()
  const blocks = useMemo(() => blocksOf(view, t), [view, t])
  return (
    <ol data-testid="message-list" aria-live="polite" {...props(styles.list)}>
      {blocks.map((block, index) => {
        if (block.kind === 'user') {
          return (
            <li key={block.id} aria-label={t('common.you')} data-testid="user-message" {...props(styles.user)}>
              {block.text ? <p {...props(styles.text)}>{block.text}</p> : null}
              {block.images.length > 0 ? (
                <div {...props(styles.images)}>
                  {block.images.map((image, at) => (
                    <img key={at} data-testid="user-image" alt="" src={`data:${image.mimeType};base64,${image.data}`} {...props(styles.image)} />
                  ))}
                </div>
              ) : null}
            </li>
          )
        }
        const first = index === 0 || blocks[index - 1]?.kind === 'user'
        return (
          <li key={block.id} aria-label={t('common.bangent')} data-testid={block.kind === 'text' ? 'assistant-message' : undefined} {...props(styles.assistant)}>
            {first ? (
              <span {...props(styles.mark, block.kind === 'trace' && styles.markAtSummary)}>
                <BrandMark size="small" />
              </span>
            ) : null}
            <div {...props(styles.content)}>
              <AssistantBlock block={block} last={index === blocks.length - 1} running={view.running} />
            </div>
          </li>
        )
      })}
      {pending.map((item) => (
        <li key={item.id} aria-label={t('common.you')} data-testid="pending-message" {...props(styles.user)}>
          <p {...props(styles.text)}>{item.text}</p>
          {item.files.map((file, i) => <p key={i} {...props(styles.caption)}>{file.name}</p>)}
          {item.error ? <><p role="alert" {...props(styles.caption, styles.error)}>{item.error}</p><Button variant="quiet" onClick={() => retry?.(item)}>{t('transcript.retry')}</Button></> : <p {...props(styles.caption)}>{t('transcript.sending')}</p>}
        </li>
      ))}
    </ol>
  )
}
