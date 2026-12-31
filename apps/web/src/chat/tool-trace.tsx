import { Button, Disclosure, Icon, Spinner, visuallyHidden } from '@bangent/ui'
import { createSessionView, formatCursor } from '@bangent/sdk'
import type { AgentMessage, FoldedTrace, ToolResult } from '@bangent/sdk'
import { border, breakpoint, color, motion, radius, size, space, type } from '@bangent/ui/tokens.stylex'
import { create, keyframes, props } from '@stylexjs/stylex'
import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import { useI18n } from '../i18n/locale'
import type { Translate } from '../i18n/translate'
import { ReplyText } from './reply-text'
import { blocksOf, editReviews, formatDuration, formatTraceAnnouncement, formatTraceSummary, stepDiffStats, stepTarget, stepText, thinkingPreview, traceStats } from './transcript';
import type { EditReview, MessageStep, StepStatus, ThinkingStep, ToolStep, TraceItem, TraceStats } from './transcript';
import { ToolOutput } from './tool-output'
import { HighlightedText, useAutoExpandForSearch, useTranscriptSearch } from './transcript-search-context'

const reducedMotion = '@media (prefers-reduced-motion: reduce)'
const forcedColors = '@media (forced-colors: active)'

const shimmer = keyframes({
  '0%': { backgroundPosition: '150% center' },
  '100%': { backgroundPosition: '-50% center' },
})

const styles = create({
  root: { minWidth: 0 },
  row: {
    display: 'flex',
    alignItems: 'center',
    gap: space.sm,
    flexGrow: 1,
    minWidth: 0,
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    lineHeight: type.monoLineHeight,
    fontWeight: 'normal',
    color: color.ink,
  },
  summary: {
    justifyContent: 'flex-start',
    flexWrap: 'nowrap',
    color: color.ink2,
    fontFamily: type.font,
    fontSize: type.controlSize,
    fontWeight: type.controlWeight,
    lineHeight: type.controlLineHeight,
    fontVariantNumeric: 'tabular-nums',
  },
  summaryText: {
    minWidth: 0,
    flexShrink: 1,
    overflowWrap: 'anywhere',
  },
  reviewPath: { fontFamily: type.monoFont, color: color.ink },
  expanded: { color: color.ink },
  shimmerText: {
    color: {
      default: 'transparent',
      [reducedMotion]: color.ink2,
      [forcedColors]: color.ink2,
    },
    backgroundImage: {
      default: `linear-gradient(90deg, ${color.ink3} 35%, ${color.ink} 50%, ${color.ink3} 65%)`,
      [reducedMotion]: 'none',
      [forcedColors]: 'none',
    },
    backgroundSize: '200% 100%',
    backgroundClip: 'text',
    WebkitBackgroundClip: 'text',
    animationName: { default: shimmer, [reducedMotion]: 'none', [forcedColors]: 'none' },
    animationDuration: '1.4s',
    animationTimingFunction: 'linear',
    animationIterationCount: 'infinite',
  },
  proseRow: {
    alignItems: 'center',
    fontFamily: type.font,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
  },
  plainRow: {
    boxSizing: 'border-box',
    display: 'flex',
    alignItems: 'center',
    minHeight: size.control,
    paddingBlock: space.xs,
    paddingInline: space.xs,
  },
  cell: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'center',
    flexShrink: 0,
    width: size.icon,
    color: color.ink3,
  },
  cellLive: {
    color: color.ink2,
  },
  dot: {
    width: size.dot,
    height: size.dot,
    borderRadius: radius.pill,
    backgroundColor: color.ink3,
  },
  messageDot: {
    width: size.dot,
    height: size.dot,
    borderRadius: radius.pill,
    borderWidth: border.hairline,
    borderStyle: 'solid',
    borderColor: color.ink3,
    boxSizing: 'border-box',
  },
  chevron: {
    display: 'inline-flex',
    transitionProperty: 'transform',
    transitionDuration: { default: motion.fast, [reducedMotion]: '0s' },
    transitionTimingFunction: motion.ease,
  },
  chevronOpen: {
    transform: 'rotate(180deg)',
  },
  status: { display: 'inline-flex' },
  done: { color: color.ink3 },
  failed: { color: color.bad },
  text: {
    flexGrow: 1,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  selectedText: { whiteSpace: 'normal', overflowWrap: 'anywhere' },
  action: { color: color.ink, fontWeight: type.controlWeight },
  target: { color: color.ink2 },
  proseLabel: {
    flexShrink: 0,
    color: color.ink2,
  },
  prosePreview: {
    flexGrow: 1,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    color: color.ink3,
  },
  diffStats: {
    display: 'inline-flex',
    alignItems: 'baseline',
    gap: space.xs,
    flexShrink: 0,
    fontVariantNumeric: 'tabular-nums',
  },
  added: { color: color.ok },
  removed: { color: color.bad },
  duration: {
    flexShrink: 0,
    color: color.ink3,
    fontVariantNumeric: 'tabular-nums',
  },
  rail: {
    minWidth: 0,
    marginBlock: space.xs,
    marginInlineStart: space.sm,
    paddingInlineStart: { default: space.md, [breakpoint.compact]: space.xs },
    borderInlineStartWidth: border.hairline,
    borderInlineStartStyle: 'solid',
    borderInlineStartColor: color.hairline,
  },
  steps: {
    margin: 0,
    padding: 0,
    listStyle: 'none',
    minWidth: 0,
  },
  step: { minWidth: 0 },
  stepPanel: {
    minWidth: 0,
    paddingInlineStart: { default: `calc(${size.icon} + ${space.sm} + ${space.xs})`, [breakpoint.compact]: space.xs },
    paddingBlockEnd: space.md,
  },
  deferredOutput: {
    fontSize: type.monoSize,
    lineHeight: type.monoLineHeight,
    maxBlockSize: '40dvh',
    overflow: 'auto',
    scrollbarGutter: 'stable',
  },
  thoughtBody: {
    margin: 0,
    minWidth: 0,
    maxHeight: '40dvh',
    overflowY: 'auto',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    fontFamily: type.font,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink2,
  },
})

/**
 * Screen-reader text that changes only when the status does: `Running <action>` or `Thinking`,
 * then the finished sentence. A trace first seen already finished (history) stays silent.
 */
function useAnnouncement(stats: TraceStats, live: boolean): string {
  const { t } = useI18n()
  const [announcement, setAnnouncement] = useState('')
  const [seenLive, setSeenLive] = useState(false)
  const latest = useRef(stats)
  const [previousKey, setPreviousKey] = useState('')
  const key = live
    ? `running:${stats.currentTool?.id ?? (stats.thinking ? 'thinking' : 'pending')}`
    : `done:${stats.toolCount}:${stats.messageCount}:${stats.failures}:${stats.durationMs ?? ''}`

  if (previousKey !== key) {
    setPreviousKey(key)
    if (live) {
      setSeenLive(true)
      if (stats.running) {setAnnouncement(formatTraceAnnouncement(stats, t))}
    }
  }
  useEffect(() => { latest.current = stats }, [stats])

  useEffect(() => {
    if (live || !seenLive) {return}
    // The last step's end time lands a render after completion; wait for it before speaking.
    const timer = setTimeout(() => {
      setAnnouncement(formatTraceAnnouncement(latest.current, t))
    }, 0)
    return () => clearTimeout(timer)
  }, [key, live, seenLive, t])

  return announcement
}

type ShownStatus = 'running' | 'done' | 'failed'

const statusLabel = (status: ShownStatus, t: Translate): string =>
  status === 'running' ? t('trace.statusRunning') : status === 'done' ? t('trace.statusDone') : t('trace.statusFailed')

const shown = (status: StepStatus): ShownStatus => (status === 'streaming' ? 'running' : status)

function StatusIcon({ status }: { status: ShownStatus }) {
  const { t } = useI18n()
  return (
    <span {...props(styles.cell)}>
      {status === 'running' ? (
        <Spinner label={statusLabel(status, t)} />
      ) : (
        <span role="img" aria-label={statusLabel(status, t)} {...props(styles.status, status === 'failed' ? styles.failed : styles.done)}>
          <Icon name={status === 'failed' ? 'x' : 'check'} tone="inherit" />
        </span>
      )}
    </span>
  )
}

const missingResult = (step: ToolStep) => step.status === 'failed' && !step.output && !step.outputDeferred

function StepLine({ step, blockId, open }: { step: ToolStep; blockId?: string; open?: boolean }) {
  const target = stepTarget(step)
  const diffStats = stepDiffStats(step)
  const search = useTranscriptSearch()
  const statusMissing = search !== null && missingResult(step)
  const selected = search?.stepId === step.id && (search.slot === 'tool-name' || search.slot === 'tool-target')
  return (
    <span {...props(styles.row)}>
      {statusMissing ? <span {...props(styles.cell)} /> : <StatusIcon status={shown(step.status)} />}
      <span title={stepText(step)} {...props(styles.text, selected && styles.selectedText)}>
        <span {...props(styles.action)}>
          {blockId !== undefined ? <HighlightedText text={step.name} scopeId={blockId} slot={`tool-name:${step.id}`} /> : step.name}
        </span>
        {target ? (
          <span {...props(styles.target)}>
            {' '}
            {blockId !== undefined ? <HighlightedText text={target} scopeId={blockId} slot={`tool-target:${step.id}`} /> : target}
          </span>
        ) : null}
      </span>
      {diffStats ? (
        <span {...props(styles.diffStats)}>
          {diffStats.added > 0 ? <span {...props(styles.added)}>+{diffStats.added}</span> : null}
          {diffStats.removed > 0 ? <span {...props(styles.removed)}>−{diffStats.removed}</span> : null}
        </span>
      ) : null}
      {step.durationMs !== undefined ? <span {...props(styles.duration)}>{formatDuration(step.durationMs)}</span> : null}
      <span aria-hidden {...props(styles.cell, styles.chevron, open && styles.chevronOpen)}>
        {open !== undefined && <Icon name="chevron-down" tone="inherit" />}
      </span>
    </span>
  )
}

function ToolStepRow({ step, sessionId, blockId, reviewPath, reviewOrder }: { step: ToolStep; sessionId: string | undefined; blockId?: string; reviewPath?: string; reviewOrder?: string }) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const search = useTranscriptSearch()
  useAutoExpandForSearch(open, setOpen, search?.output && search.stepId === step.id ? search : null)
  const [loaded, setLoaded] = useState<ToolResult | 'failed'>()
  const failed = step.status === 'failed'
  const deferred = step.outputDeferred && sessionId !== undefined
  const output = step.output ?? (loaded === 'failed' ? undefined : loaded)
  const needsOutput = open && deferred && !output && loaded !== 'failed'
  const callId = step.id
  useEffect(() => {
    if (!needsOutput || sessionId === undefined) {return}
    const controller = new AbortController()
    const { signal } = controller
    void api.sessions.toolResult(sessionId, callId, { signal }).then(
      (result) => {if (!signal.aborted) {setLoaded(result)}},
      () => {if (!signal.aborted) {setLoaded('failed')}},
    )
    return () => controller.abort()
  }, [needsOutput, sessionId, callId])
  return (
    <li data-testid={reviewPath ? undefined : 'tool-step'} {...props(styles.step)}>
      {step.output || deferred ? (
        <Disclosure
          open={open}
          onOpenChange={setOpen}
          inline={!!reviewPath}
          triggerTestId={reviewPath ? 'edit-review' : failed ? 'tool-step-failed' : 'tool-step-trigger'}
          panelTestId="tool-step-panel"
          trigger={reviewPath ? (
            <span {...props(styles.row, styles.summary)}>
              <span {...props(styles.proseLabel)}>{t('trace.reviewEdit')}{reviewOrder && ` ${reviewOrder}`}</span>
              <span {...props(styles.summaryText, styles.reviewPath)}>{reviewPath}</span>
              <span aria-hidden {...props(styles.cell, styles.chevron, open && styles.chevronOpen)}>
                <Icon name="chevron-down" tone="inherit" />
              </span>
            </span>
          ) : <StepLine open={open} step={output ? { ...step, output } : step} {...(blockId !== undefined && { blockId })} />}
        >
          {open ? <div {...props(!reviewPath && styles.stepPanel)}>
            <div aria-busy={needsOutput} {...props(deferred && styles.deferredOutput)}>
              {output ? <ToolOutput step={{ ...step, output }} scrollable={!deferred} {...(blockId !== undefined && { blockId })} /> : loaded === 'failed' ? (
                <>
                  <p role="alert" {...props(styles.failed)}>{t('trace.outputUnavailable')}</p>
                  <Button variant="quiet" onClick={() => setLoaded(undefined)}>{t('common.retry')}</Button>
                </>
              ) : <Spinner pattern="pulse" label={t('common.loading')} />}
            </div>
          </div> : null}
        </Disclosure>
      ) : (
        <div {...props(styles.plainRow)}>
          <StepLine step={step} {...(blockId !== undefined && { blockId })} />
        </div>
      )}
    </li>
  )
}

function ThinkingStepRow({ step, blockId }: { step: ThinkingStep; blockId?: string }) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const search = useTranscriptSearch()
  useAutoExpandForSearch(open, setOpen, search?.slot === 'thinking' && `${search.messageId}:${search.messageSlot}` === step.id ? search : null)
  const preview = thinkingPreview(step.text)
  return (
    <li data-testid="thinking-step" {...props(styles.step)}>
      <Disclosure
        open={open}
        onOpenChange={setOpen}
        triggerTestId="thinking-step-trigger"
        panelTestId="thinking-step-panel"
        trigger={
          <span {...props(styles.row, styles.proseRow)}>
            <span {...props(styles.cell, step.streaming && styles.cellLive)}>
              {step.streaming ? <Spinner pattern="breathe" label={t('trace.thinking')} /> : <span aria-hidden {...props(styles.dot)} />}
            </span>
            <span {...props(styles.proseLabel, step.streaming && styles.shimmerText)}>{step.streaming ? t('trace.thinkingEllipsis') : t('trace.thought')}</span>
            {preview ? <span {...props(styles.prosePreview)}>{preview}</span> : null}
            <span aria-hidden {...props(styles.cell)}>
              <span {...props(styles.chevron, open && styles.chevronOpen)}>
                <Icon name="chevron-down" tone="inherit" />
              </span>
            </span>
          </span>
        }
      >
        <div {...props(styles.stepPanel)}>
          <p {...props(styles.thoughtBody)}>
            {blockId !== undefined ? <HighlightedText text={step.text} scopeId={blockId} slot={`thinking:${step.id}`} /> : step.text}
          </p>
        </div>
      </Disclosure>
    </li>
  )
}

function MessageStepRow({ step }: { step: MessageStep }) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const search = useTranscriptSearch()
  useAutoExpandForSearch(open, setOpen, search?.markdown && `${search.messageId}:${search.messageSlot}` === step.id ? search : null)
  const preview = thinkingPreview(step.text)
  return (
    <li data-testid="message-step" {...props(styles.step)}>
      <Disclosure
        open={open}
        onOpenChange={setOpen}
        triggerTestId="message-step-trigger"
        panelTestId="message-step-panel"
        trigger={
          <span {...props(styles.row, styles.proseRow)}>
            <span {...props(styles.cell)}>
              <span aria-hidden {...props(styles.messageDot)} />
            </span>
            <span {...props(styles.proseLabel)}>{t('trace.message')}</span>
            {preview ? <span {...props(styles.prosePreview)}>{preview}</span> : null}
            <span aria-hidden {...props(styles.cell)}>
              <span {...props(styles.chevron, open && styles.chevronOpen)}>
                <Icon name="chevron-down" tone="inherit" />
              </span>
            </span>
          </span>
        }
      >
        <div {...props(styles.stepPanel)}>
          <ReplyText text={step.text} streaming={false} searchId={step.id} />
        </div>
      </Disclosure>
    </li>
  )
}

async function readTrace(session: string, { from, end, epoch, traceEpoch }: FoldedTrace, signal: AbortSignal, t: Translate) {
  const messages: Array<AgentMessage> = []
  let after: string | null = formatCursor({ epoch, seq: from })
  while (after) {
    const page = await api.sessions.historyAfter(session, after, { compact: true, openUI: 2, traceEpoch, end, signal })
    signal.throwIfAborted()
    if (!page.messages.length || messages.length + page.messages.length > end - from) {throw new Error('Invalid trace range')}
    messages.push(...page.messages)
    after = page.after
  }
  const trace = blocksOf(createSessionView({ messages }), t, from).find(block => block.kind === 'trace')
  if (!trace || messages.length !== end - from) {throw new Error('Incomplete trace')}
  return trace.items
}

export interface ToolTraceProps {
  folded?: FoldedTrace | undefined
  items: ReadonlyArray<TraceItem>
  sessionId?: string
  blockId?: string
  /** The trailing trace of a response still streaming: more steps may follow. */
  pending?: boolean
}

export function ToolTrace({ items: initial, folded, sessionId, blockId, pending = false }: ToolTraceProps) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const [detail, setDetail] = useState<Array<TraceItem> | 'failed'>()
  const [showEarlier, setShowEarlier] = useState(false)
  const needsTrace = open || showEarlier
  useEffect(() => {
    if (!needsTrace || !folded || !sessionId || detail) {return}
    const controller = new AbortController()
    const { signal } = controller
    void readTrace(sessionId, folded, signal, t).then(
      items => {if (!signal.aborted) {setDetail(items)}},
      () => {if (!signal.aborted) {setDetail('failed')}},
    )
    return () => controller.abort()
  }, [needsTrace, folded, sessionId, detail, t])
  const items = Array.isArray(detail) ? [...detail, ...initial] : initial
  const stats = traceStats(initial)
  if (folded) {
    stats.toolCount += folded.toolCount
    stats.thoughtCount += folded.thoughtCount
    stats.messageCount += folded.messageCount
    stats.failures += folded.failures
  }
  const live = stats.running || pending
  const search = useTranscriptSearch()
  const failures = search ? stats.failures - items.filter((item) => item.kind === 'tool' && missingResult(item.step)).length : stats.failures
  const selectedStep = search?.stepId ?? (search?.messageSlot === undefined ? undefined : `${search.messageId}:${search.messageSlot}`)
  useAutoExpandForSearch(open, setOpen, selectedStep && items.some(({ step }) => step.id === selectedStep) ? search : null)
  const singleThought = items.length === 1 && items[0]?.kind === 'thinking' ? items[0].step : null
  const singleMessage = items.length === 1 && items[0]?.kind === 'message' ? items[0].step : null

  const { earlier, recent, total } = editReviews(search ? [] : items, sessionId, search || Array.isArray(detail) ? undefined : folded)
  const earlierCount = total - recent.length
  const loading = detail === 'failed' ? (
    <>
      <p role="alert" {...props(styles.failed)}>{t('trace.detailsUnavailable')}</p>
      <Button variant="quiet" onClick={() => setDetail(undefined)}>{t('common.retry')}</Button>
    </>
  ) : folded && !detail ? <Spinner pattern="pulse" label={t('common.loading')} /> : null
  const reviewRow = ({ step, path, position }: EditReview) => (
    <ToolStepRow key={`${sessionId ?? ''}:${step.id}`} step={step} sessionId={sessionId} reviewPath={path} reviewOrder={total > 1 ? `${position}/${total}` : undefined} />
  )
  const announcement = useAnnouncement(stats, live)

  return (
    <div data-testid="tool-group" aria-live="off" {...props(styles.root)}>
      <Disclosure
        inline
        open={open}
        onOpenChange={setOpen}
        triggerTestId="tool-summary"
        panelTestId="tool-panel"
        trigger={
          <span {...props(styles.row, styles.summary, open && styles.expanded)}>
            {live ? (
              <span {...props(styles.cell, styles.cellLive)}>
                <Spinner pattern={stats.currentTool ? 'orbit' : 'breathe'} label={stats.currentTool ? t('trace.running') : t('trace.thinking')} />
              </span>
            ) : stats.toolCount > 0 && (failures > 0 || stats.failures === 0) ? (
              <span aria-hidden {...props(styles.cell, failures > 0 && styles.failed)}>
                <Icon name={failures > 0 ? 'x' : 'check'} tone="inherit" />
              </span>
            ) : null}
            <span {...props(styles.summaryText)}>
              <span {...props(live && styles.shimmerText)}>{formatTraceSummary(stats, items, pending, t, !!folded || total > 0)}</span>
              {failures > 0 && <span {...props(styles.failed)}> · {t('trace.failed', { count: failures })}</span>}
            </span>
            <span aria-hidden {...props(styles.cell)}>
              <span {...props(styles.chevron, open && styles.chevronOpen)}>
                <Icon name="chevron-down" tone="inherit" />
              </span>
            </span>
          </span>
        }
      >
        <div {...props(styles.rail)}>
          {loading ?? (singleThought ? (
            <p data-testid="thinking-panel" {...props(styles.thoughtBody)}>
              {blockId !== undefined ? <HighlightedText text={singleThought.text} scopeId={blockId} slot={`thinking:${singleThought.id}`} /> : singleThought.text}
            </p>
          ) : singleMessage ? (
            <div data-testid="message-panel">
              <ReplyText text={singleMessage.text} streaming={false} searchId={singleMessage.id} />
            </div>
          ) : (
            <ol {...props(styles.steps)}>
              {items.map((item) =>
                item.kind === 'thinking' ? (
                  <ThinkingStepRow key={item.step.id} step={item.step} {...(blockId !== undefined && { blockId })} />
                ) : item.kind === 'message' ? (
                  <MessageStepRow key={item.step.id} step={item.step} />
                ) : (
                  <ToolStepRow key={`${sessionId ?? ''}:${item.step.id}`} step={item.step} sessionId={sessionId} {...(blockId !== undefined && { blockId })} />
                ),
              )}
            </ol>
          ))}
        </div>
      </Disclosure>
      {!open && earlierCount > 0 ? (
        <Disclosure
          inline
          open={showEarlier}
          onOpenChange={setShowEarlier}
          triggerTestId="earlier-edits"
          trigger={
            <span {...props(styles.row, styles.summary)}>
              {t('trace.earlierEdits', { count: earlierCount })}
              <span aria-hidden {...props(styles.cell, styles.chevron, showEarlier && styles.chevronOpen)}>
                <Icon name="chevron-down" tone="inherit" />
              </span>
            </span>
          }
        >
          {showEarlier ? loading ?? <ol {...props(styles.steps)}>{earlier.map(reviewRow)}</ol> : null}
        </Disclosure>
      ) : null}
      {!open && total > 0 ? <ol {...props(styles.steps)}>{recent.map(reviewRow)}</ol> : null}
      <span data-testid="tool-live" role="status" aria-live="polite" aria-atomic="true" {...props(visuallyHidden.root)}>
        {announcement}
      </span>
    </div>
  )
}
