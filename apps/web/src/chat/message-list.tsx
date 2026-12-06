import { Button, Dialog, Disclosure, Spinner } from '@bangent/ui'
import { breakpoint, color, radius, space, type } from '@bangent/ui/tokens.stylex'
import type { SessionView } from '@bangent/sdk'
import { create, props } from '@stylexjs/stylex'
import { memo, useMemo, useState } from 'react'
import { useI18n } from '../i18n/locale'
import type { PendingSubmission } from './use-submissions'
import { ReplyText } from './reply-text'
import { ToolTrace } from './tool-trace'
import { blocksOf, formatDuration } from './transcript';
import type { Block } from './transcript';
import { HighlightedText, useAutoExpandForSearch, useTranscriptSearch } from './transcript-search-context'
import { formatCost, formatTokens } from './usage'
import { readingIndex } from './reading-position'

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
  assistant: { minWidth: 0 },
  awaiting: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: space.xs,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink2,
  },
  earlier: {
    display: 'flex',
    justifyContent: 'center',
    paddingBlockEnd: space.sm,
  },
  text: {
    margin: 0,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    fontSize: type.bodySize,
    lineHeight: type.bodyLineHeight,
  },
  images: { display: 'flex', flexWrap: 'wrap', gap: space.sm, marginBlockStart: space.sm },
  image: { display: 'block', width: '12rem', maxWidth: '100%', height: 'auto', aspectRatio: '3 / 2', borderRadius: radius.sm, objectFit: 'contain' },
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
  resendAction: { marginInlineStart: space.sm },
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

function Collapsed({ label, text, testId, blockId }: { label: string; text: string; testId: string; blockId: string }) {
  const [open, setOpen] = useState(false)
  const search = useTranscriptSearch()
  useAutoExpandForSearch(open, setOpen, search?.summary && search.messageId === blockId ? search : null)
  return (
    <div data-testid={testId}>
      <Disclosure open={open} onOpenChange={setOpen} trigger={<span {...props(styles.summary)}>{label}</span>}>
        <pre {...props(styles.mono)}><HighlightedText text={text} scopeId={blockId} slot="summary" /></pre>
      </Disclosure>
    </div>
  )
}

function AssistantBlock({ block, last, running, sessionId }: { block: Exclude<Block, { kind: 'user' }>; last: boolean; running: boolean; sessionId: string | undefined }) {
  const { t } = useI18n()
  switch (block.kind) {
    case 'text':
      return <ReplyText text={block.text} streaming={block.streaming} searchId={block.id} />
    case 'trace':
      return <ToolTrace items={block.items} blockId={block.id} pending={running && last} {...(sessionId !== undefined && { sessionId })} />
    case 'bash':
      return (
        <div data-testid="bash-run">
          <pre {...props(styles.mono)}>
            <span {...props(styles.command)}>$ <HighlightedText text={block.command} scopeId={block.id} slot="bash-command" /></span>
            {block.output ? (
              <>
                {'\n'}
                <HighlightedText text={block.output} scopeId={block.id} slot="bash-output" />
              </>
            ) : null}
          </pre>
          {block.running ? null : block.cancelled || (block.exitCode !== undefined && block.exitCode !== 0) ? (
            <p {...props(styles.caption, styles.error)}>{block.cancelled ? t('transcript.cancelled') : t('transcript.exit', { code: block.exitCode ?? 0 })}</p>
          ) : null}
        </div>
      )
    case 'summary':
      return <Collapsed testId="summary" label={block.title} text={block.text} blockId={block.id} />
    case 'note':
      return (
        <p data-testid={block.tone === 'error' ? 'reply-error' : 'reply-note'} {...props(styles.caption, block.tone === 'error' && styles.error)}>
          <HighlightedText text={block.text} scopeId={block.id} slot="note" />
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
    : <li key={i} aria-label={t('common.bangent')} {...props(styles.assistant)}>
      <ReplyText text={text} streaming={i === messages.length - 1} /></li>)}
  </ol>
}

function ConfirmResend({ onConfirm }: { onConfirm: () => void }) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  return <Dialog
    open={open}
    onOpenChange={setOpen}
    triggerLabel={t('transcript.reviewResend')}
    title={t('transcript.confirmResendTitle')}
    description={t('transcript.confirmResendDescription')}
    closeLabel={t('common.cancel')}
    testIds={{ trigger: 'review-resend', popup: 'confirm-resend', close: 'cancel-resend' }}
    actions={<Button variant="fill" style={styles.resendAction} data-testid="resend" onClick={() => {
      if (!open) {return}
      setOpen(false)
      onConfirm()
    }}>{t('transcript.resend')}</Button>}
  />
}

export const MessageList = memo(function MessageList({
  view,
  sessionId,
  base = 0,
  earlier,
  loadingEarlier = false,
  disableEarlier = false,
  historyGap = false,
  partial = false,
  pending = [],
  awaiting = false,
  retry,
}: {
  view: SessionView
  sessionId?: string | undefined
  /** Pi's index of `view.messages[0]`, so block ids stay absolute across a page loaded before this one. */
  base?: number
  earlier?: (() => void) | undefined
  loadingEarlier?: boolean
  disableEarlier?: boolean
  historyGap?: boolean
  partial?: boolean
  pending?: ReadonlyArray<PendingSubmission>
  /** A run has started but Pi has not written anything yet: the reply's own row stands in. */
  awaiting?: boolean
  retry?: (item: PendingSubmission, confirmUnconfirmed?: boolean) => void
}) {
  const { t } = useI18n()
  const blocks = useMemo(() => blocksOf(view, t, base), [view, t, base])
  return (
    <ol data-testid="message-list" aria-live={partial ? 'off' : 'polite'} {...props(styles.list)}>
      {earlier ? (
        <li {...props(styles.earlier)}>
          <Button variant="quiet" disabled={loadingEarlier || disableEarlier} onClick={earlier} data-testid={historyGap ? 'load-history-gap' : 'load-earlier'}>
            {t(loadingEarlier ? 'common.loading' : historyGap ? 'transcript.loadHistoryGap' : 'transcript.loadEarlier')}
          </Button>
        </li>
      ) : null}
      {blocks.map((block, index) => {
        const savedIndex = readingIndex(block.id)
        const anchor = savedIndex !== undefined && savedIndex < base + view.messages.length ? block.id : undefined
        if (block.kind === 'user') {
          return (
            <li key={block.id} aria-label={t('common.you')} data-testid="user-message" data-turn={block.id} data-reading-anchor={anchor} {...props(styles.user)}>
              {block.text ? <p {...props(styles.text)}><HighlightedText text={block.text} scopeId={block.id} slot="user" /></p> : null}
              {block.images.length > 0 ? (
                <div {...props(styles.images)}>
                  {block.images.map((image, at) => (
                    <img key={at} data-testid="user-image" alt="" width={192} height={128} src={`data:${image.mimeType};base64,${image.data}`} {...props(styles.image)} />
                  ))}
                </div>
              ) : null}
            </li>
          )
        }
        return (
          <li key={block.id} aria-label={t('common.bangent')} data-testid={block.kind === 'text' ? 'assistant-message' : undefined} data-reading-anchor={anchor} {...props(styles.assistant)}>
            <AssistantBlock block={block} last={index === blocks.length - 1} running={view.running} sessionId={sessionId} />
          </li>
        )
      })}
      {pending.map((item) => (
        <li key={item.id} aria-label={t('common.you')} data-testid="pending-message" data-turn={item.id} {...props(styles.user)}>
          <p {...props(styles.text)}>{item.text}</p>
          {item.files.map((file, i) => <p key={i} {...props(styles.caption)}>{file.name}</p>)}
          {item.status === 'unconfirmed' ? <>
            <p data-testid="delivery-unconfirmed" {...props(styles.caption)}>{t('transcript.deliveryUnconfirmed')}</p>
            <ConfirmResend onConfirm={() => retry?.(item, true)} />
          </> : item.status === 'failed' ? <>
            <p role="alert" {...props(styles.caption, styles.error)}>{item.error}</p>
            <Button variant="quiet" onClick={() => retry?.(item)}>{t('transcript.retry')}</Button>
          </> : <p {...props(styles.caption)}>{t('transcript.sending')}</p>}
        </li>
      ))}
      {awaiting ? (
        <li aria-label={t('common.bangent')} data-testid="awaiting-response" {...props(styles.assistant)}>
          <span {...props(styles.awaiting)}>
            <span aria-hidden="true"><Spinner pattern="pulse" /></span>
            {t('status.awaitingResponse')}
          </span>
        </li>
      ) : null}
    </ol>
  )
})
