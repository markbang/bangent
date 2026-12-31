import { Button, Disclosure, focusRing, Spinner } from '@bangent/ui'
import { border, breakpoint, color, radius, size, space, type } from '@bangent/ui/tokens.stylex'
import { Link } from '@tanstack/react-router'
import { answerEditText, messageCount } from '@bangent/sdk'
import type { AnswerAction, SessionView } from '@bangent/sdk'
import { create, props } from '@stylexjs/stylex'
import { Fragment, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { api } from '../api'
import { actionSignal } from '../api-fetch'
import { ReplyEditsContext, sameAnswer } from './reply-edits'
import { useI18n } from '../i18n/locale'
import type { PendingSubmission } from './use-submissions'
import { ReplyText } from './reply-text'
import { ToolTrace } from './tool-trace'
import { blocksOf, formatDuration } from './transcript';
import type { Block } from './transcript';
import { page } from '../page-styles'
import { HighlightedText, renderHighlightedLines, useAutoExpandForSearch, useTranscriptSearch } from './transcript-search-context'
import { formatCost, formatTokens } from './usage'
import { readingIndex } from './reading-position'

const styles = create({
  list: {
    display: 'grid',
    // Changing max-width or padding on the prompt itself suppresses native scroll anchoring.
    gridTemplateColumns: { default: 'minmax(0, 1fr) min(85%, 64ch)', [breakpoint.compact]: 'minmax(0, 1fr) 92%' },
    rowGap: space.md,
    margin: 0,
    padding: 0,
    listStyle: 'none',
    minWidth: 0,
  },
  user: {
    gridColumnStart: 2,
    justifySelf: 'end',
    maxWidth: '100%',
    minWidth: 0,
    marginBlockStart: { default: `calc(${space.x2l} - ${space.md})`, ':first-child': 0 },
    marginBlockEnd: space.md,
    paddingBlock: space.sm,
    paddingInline: space.md,
    borderRadius: radius.xl,
    borderEndEndRadius: radius.sm,
    backgroundColor: color.surface2,
    textAlign: 'start',
  },
  assistant: { gridColumnStart: 1, gridColumnEnd: -1, minWidth: 0 },
  resultRow: { position: 'relative' },
  resultEnd: { position: 'absolute', bottom: 0, insetInlineStart: 0, width: border.hairline, height: border.hairline, pointerEvents: 'none' },
  awaiting: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: space.xs,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink2,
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
    padding: space.md,
    backgroundColor: color.surface2,
    borderRadius: radius.md,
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
  check: { maxWidth: '100%', paddingInline: 0, verticalAlign: 'middle', color: color.iris },
  digest: { display: 'flex', flexDirection: 'column', gap: space.lg, margin: 0, padding: 0, listStyle: 'none' },
  source: {
    boxSizing: 'border-box',
    minWidth: size.touchTarget,
    maxWidth: '100%',
    verticalAlign: 'middle',
    alignItems: 'flex-end',
    marginInlineStart: `calc(${space.xs} * -1)`,
    paddingBlock: space.xs,
    borderRadius: radius.sm,
    fontWeight: type.controlWeight,
    color: { default: color.iris, ':active': color.ink },
    backgroundColor: { default: 'transparent', ':active': color.surfacePressed },
    textDecorationThickness: { default: border.hairline, ':hover': border.rule, ':active': border.rule },
    WebkitTapHighlightColor: 'transparent',
  },
  sourcePressed: { backgroundColor: color.surfacePressed, color: color.ink },
  error: { color: color.bad },
  notice: { marginBlock: space.sm },
  actions: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: space.sm },
  metrics: {
    margin: 0,
    paddingBlockStart: space.xs,
    overflowWrap: 'anywhere',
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

function OriginalReply({ session, id, children }: { session: string; id: string; children: ReactNode }) {
  const { t } = useI18n()
  const [reply, setReply] = useState<'loading' | 'failed' | { text: string }>()
  const active = useRef<AbortController | undefined>(undefined)
  useLayoutEffect(() => () => active.current?.abort(), [])

  const close = () => {
    active.current?.abort()
    active.current = undefined
    setReply(undefined)
  }
  const toggle = async () => {
    if (active.current) {close(); return}
    const permission = actionSignal()
    if (permission.aborted) {return}
    const controller = new AbortController()
    active.current = controller
    const { signal } = controller
    permission.addEventListener('abort', close, { signal })
    setReply('loading')
    try {
      const { text } = await api.sessions.originalReply(session, id, { signal })
      if (signal.aborted) {return}
      if (typeof text !== 'string' || !text) {throw new Error('Missing original reply')}
      setReply({ text })
    } catch {
      if (signal.aborted) {return}
      controller.abort()
      active.current = undefined
      setReply('failed')
    }
  }

  const open = typeof reply === 'object'
  return <>
    <div {...props(styles.actions)}>
      {children}
      <Button variant="quiet" aria-expanded={open} onClick={() => void toggle()}>
        {t(open ? 'transcript.hideOriginal' : reply === 'loading' ? 'common.cancel' : 'transcript.showOriginal')}
      </Button>
      <span role="status" {...props(styles.caption, reply === 'failed' && styles.error)}>
        {reply === 'loading' ? t('common.loading') : reply === 'failed' && t('transcript.originalFailed')}
      </span>
    </div>
    {open && <>
      <pre {...props(styles.mono)}>{reply.text}</pre>
      <CopyText text={reply.text} />
    </>}
  </>
}

function DigestNotice({ block }: { block: Extract<Block, { kind: 'note' }> }) {
  const [pressed, setPressed] = useState<string>()
  const search = useTranscriptSearch()
  const range = search?.messageId === block.id && search.slot === 'note' ? search.range : undefined
  const lines = block.text.split('\n')
  const marked = renderHighlightedLines(lines, range)
  return <div data-testid="reply-note" {...props(styles.text)}>
    <p lang={lines[0] === '项目日报' ? 'zh' : 'en'} {...props(styles.caption)}>{marked[0]}</p>
    <ul role="list" {...props(styles.digest)}>
      {block.digest?.map((sessionId, index) => <li key={sessionId}>
        <Link to="/s/$sessionId" params={{ sessionId }}
          {...props(page.link, styles.text, styles.source, pressed === sessionId && styles.sourcePressed, focusRing.ring)}
          onPointerDown={event => {
            if (event.isPrimary && event.pointerType === 'touch') {setPressed(sessionId)}
          }}
          onPointerCancel={() => setPressed(undefined)}
          onPointerLeave={() => setPressed(undefined)}
          onPointerUp={() => setPressed(undefined)}
        >
          <bdi>{marked[2 * index + 1]}</bdi>
        </Link>
        <p dir="auto" {...props(styles.text)}>{marked[2 * index + 2]}</p>
      </li>)}
    </ul>
  </div>
}

function CheckNotice({ block }: { block: Extract<Block, { kind: 'note' }> }) {
  const search = useTranscriptSearch()
  const lines = block.checks ?? []
  const range = search?.messageId === block.id && search.slot === 'note' ? search.range : undefined
  const marked = renderHighlightedLines(lines.map(line => line.text), range)
  return <p data-testid="reply-note" {...props(styles.text)}>
    {lines.map((line, index) => <Fragment key={index}>
      {index > 0 && '\n'}{line.link ? <a href={line.text} target="_blank" rel="noopener noreferrer" {...props(page.link, styles.check)}>
        <span>{marked[index]}</span>
      </a> : marked[index]}
    </Fragment>)}
  </p>
}

function AssistantBlock({ block, last, running, sessionId }: { block: Exclude<Block, { kind: 'user' }>; last: boolean; running: boolean; sessionId: string | undefined }) {
  const { t } = useI18n()
  switch (block.kind) {
    case 'text': {
      const answer = <ReplyText key={sessionId} text={block.text} streaming={block.streaming} searchId={block.id} program={block.program} viewProgram={block.viewProgram} answerId={block.answerId} />
      return sessionId && block.originalReplyId
        ? <OriginalReply key={`${sessionId}:${block.originalReplyId}`} session={sessionId} id={block.originalReplyId}>{answer}</OriginalReply>
        : answer
    }
    case 'trace':
      return <>
        <ToolTrace key={block.folded && `${sessionId}:${block.folded.epoch}:${block.folded.traceEpoch}:${block.folded.end}`} folded={block.folded} items={block.items} blockId={block.id} pending={running && last} {...(sessionId !== undefined && { sessionId })} />
        {block.notice && <p {...props(styles.caption)}>{block.notice}</p>}
      </>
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
      if (block.digest && sessionId) {return <DigestNotice block={block} />}
      if (block.checks) {return <CheckNotice block={block} />}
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

function CopyText({ text, retry }: { text: string; retry?: () => void }) {
  const { t } = useI18n()
  const [feedback, setFeedback] = useState<'copied' | 'failed'>()
  const attempt = useRef(0)
  useEffect(() => {
    if (feedback !== 'copied') {return}
    const timer = setTimeout(() => setFeedback(undefined), 2000)
    return () => clearTimeout(timer)
  }, [feedback])

  const copy = async () => {
    const current = ++attempt.current
    setFeedback(undefined)
    try {
      await navigator.clipboard.writeText(text)
      if (current === attempt.current) {setFeedback('copied')}
    } catch {
      if (current === attempt.current) {setFeedback('failed')}
    }
  }

  return <>
    <div {...props(styles.actions)}>
      <Button variant={retry ? 'line' : 'quiet'} onClick={() => void copy()}>{t('transcript.copyText')}</Button>
      {retry && <Button variant="quiet" onClick={retry}>{t('transcript.retry')}</Button>}
    </div>
    <p role="status" {...props(styles.caption, feedback === 'failed' && styles.error)}>
      {feedback && t(feedback === 'copied' ? 'files.copied' : 'transcript.copyFailed')}
    </p>
  </>
}

function AnswerActions({ session }: { session: string }) {
  const edits = useContext(ReplyEditsContext)
  const { t } = useI18n()
  const [failed, setFailed] = useState<AnswerAction>()
  const [sending, setSending] = useState(false)
  const undoButton = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)
  const current = edits?.current
  useEffect(() => {
    if (sending || edits?.busy || !restoreFocus.current) {return}
    restoreFocus.current = false
    if (document.activeElement === document.body) {undoButton.current?.focus({ preventScroll: true })}
  }, [sending, edits?.busy, current])
  if (!edits || !current) {return null}
  const { proposal, undo, id, revision } = current
  const apply = proposal && answerEditText(current, [proposal.change])
  const restore = undo && answerEditText(current, [undo.change])
  if (!apply && !restore && !failed) {return null}
  const submit = async (action: 'accept' | 'undo') => {
    const signal = actionSignal()
    if (signal.aborted || sending || edits.busy || edits.preview) {return}
    const repeated = failed && sameAnswer(failed, current) && (failed.action === 'accept'
      ? action === 'accept' && failed.proposalId === proposal?.proposalId
      : action === 'undo' && failed.undoId === undo?.undoId)
    const requestId = repeated ? failed.requestId : crypto.randomUUID()
    const request = action === 'accept' ? proposal && { id, revision, requestId, action, proposalId: proposal.proposalId }
      : undo && { id, revision, requestId, action, undoId: undo.undoId }
    if (!request) {return}
    restoreFocus.current = action === 'accept' && !!document.activeElement?.matches(':focus-visible')
    setSending(true)
    setFailed(undefined)
    try {
      await api.sessions.changeAnswer(session, request, { signal })
    } catch {
      if (!signal.aborted) {setFailed(request)}
    } finally {
      setSending(false)
      if (!signal.aborted) {edits.refresh()}
    }
  }
  const disabled = sending || edits.busy || !!edits.preview
  return <li {...props(styles.assistant)}>
    {apply && <div {...props(styles.actions)}>
      <span {...props(styles.text)}>{apply}</span>
      <Button disabled={disabled} onClick={() => void submit('accept')}>{t('compose.acceptChange')}</Button>
    </div>}
    {restore && <div {...props(styles.actions)}>
      <span {...props(styles.caption)}>{t('compose.restoreChange', { change: restore })}</span>
      <Button ref={undoButton} disabled={disabled} onClick={() => void submit('undo')}>{t('compose.undoChange')}</Button>
    </div>}
    {failed && <p role="alert" {...props(styles.caption, styles.error)}>{t('compose.actionFailed')}</p>}
  </li>
}

export const MessageList = memo(function MessageList({
  view,
  sessionId,
  base = 0,
  partial = false,
  pending = [],
  awaiting = false,
  retry,
  restore,
}: {
  view: SessionView
  sessionId?: string | undefined
  /** Pi's index of `view.messages[0]`, so block ids stay absolute across a page loaded before this one. */
  base?: number
  partial?: boolean
  pending?: ReadonlyArray<PendingSubmission>
  /** A run has started but Pi has not written anything yet: the reply's own row stands in. */
  awaiting?: boolean
  retry?: (item: PendingSubmission) => void
  restore?: (item: PendingSubmission) => void
}) {
  const { t } = useI18n()
  const edits = useContext(ReplyEditsContext)
  const blocks = useMemo(() => blocksOf(view, t, base), [view, t, base])
  const end = base + messageCount(view.messages)
  const conclusion = blocks.length - (blocks.at(-1)?.kind === 'metrics' ? 2 : 1)
  return (
    <ol data-testid="message-list" aria-live={partial ? 'off' : 'polite'} {...props(styles.list)}>
      {blocks.map((block, index) => {
        const savedIndex = readingIndex(block.id)
        const anchor = savedIndex !== undefined && savedIndex < end ? block.id : undefined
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
        const result = index === blocks.length - 1 && view.resultId !== undefined
        const content = index === conclusion && view.resultId !== undefined
        return (
          <li key={block.id} data-result-content={content ? '' : undefined} aria-label={t('common.bangent')} data-testid={block.kind === 'text' ? 'assistant-message' : undefined} data-reading-anchor={anchor} {...props(styles.assistant, result && styles.resultRow)}>
            <AssistantBlock block={block} last={index === blocks.length - 1} running={view.running} sessionId={sessionId} />
            {result ? <span aria-hidden="true" data-result-end="" {...props(styles.resultEnd)} /> : null}
          </li>
        )
      })}
      {sessionId && view.currentAnswer && !partial && <AnswerActions key={`${sessionId}:${view.currentAnswer.id}`} session={sessionId} />}
      {pending.map((item) => {
        const text = [item.text, item.edit?.preview].filter(Boolean).join('\n\n')
        return <li key={`${item.session}:${item.id}`} aria-label={t('common.you')} data-testid="pending-message" data-turn={item.id} {...props(styles.user)}>
          <p {...props(styles.text)}>{text}</p>
          {item.files.map((file, i) => <p key={i} {...props(styles.caption)}>{file.name}</p>)}
          {item.status === 'unconfirmed' ? <>
            <p role="alert" {...props(styles.caption, styles.notice)}>{t('transcript.unconfirmed')}</p>
            <CopyText text={text} retry={() => retry?.(item)} />
          </> : item.status === 'failed' ? <>
            <p role="alert" {...props(styles.caption, styles.error)}>{item.error}</p>
            {item.edit && <Button variant="quiet" disabled={!restore || edits?.busy} onClick={() => restore?.(item)}>{t('compose.reviewEdits')}</Button>}
            {(!item.edit || sameAnswer(item.edit.answerEdit, edits?.current)) &&
              <Button variant="quiet" disabled={!!item.edit && edits?.busy} onClick={() => retry?.(item)}>{t('transcript.retry')}</Button>}
          </> : item.status === 'sending' ? <p {...props(styles.caption)}>{t('transcript.sending')}</p> : null}
        </li>
      })}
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
