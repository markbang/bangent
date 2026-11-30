import { Disclosure, Icon, Spinner, ThinkingIndicator, visuallyHidden } from '@bangent/ui'
import { border, color, motion, radius, size, space, type } from '@bangent/ui/tokens.stylex'
import * as stylex from '@stylexjs/stylex'
import { useEffect, useRef, useState } from 'react'
import { ReplyText } from './reply-text'
import {
  formatDuration,
  formatTraceAnnouncement,
  formatTraceSummary,
  stepDiffStats,
  stepTarget,
  stepText,
  thinkingPreview,
  traceStats,
  type MessageStep,
  type StepStatus,
  type ThinkingStep,
  type ToolStep,
  type TraceItem,
  type TraceStats,
} from './transcript'
import { ToolOutput } from './tool-output'

const reducedMotion = '@media (prefers-reduced-motion: reduce)'
const forcedColors = '@media (forced-colors: active)'

const shimmer = stylex.keyframes({
  '0%': { backgroundPosition: '150% center' },
  '100%': { backgroundPosition: '-50% center' },
})

const styles = stylex.create({
  root: { minWidth: 0 },
  row: {
    display: 'flex',
    alignItems: 'baseline',
    gap: size.iconGap,
    flexGrow: 1,
    minWidth: 0,
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    lineHeight: type.monoLineHeight,
    fontWeight: 'normal',
    color: color.ink,
  },
  summary: {
    alignItems: 'center',
    justifyContent: 'flex-start',
    flexWrap: 'wrap',
    color: color.ink3,
    fontFamily: type.font,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    fontVariantNumeric: 'tabular-nums',
  },
  summaryLive: {
    color: color.ink2,
  },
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
  action: { color: color.ink },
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
    paddingInlineStart: space.md,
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
    paddingInlineStart: space.xl,
    paddingBottom: space.sm,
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
  const [announcement, setAnnouncement] = useState('')
  const seenLive = useRef(false)
  const latest = useRef(stats)
  const lastFinished = useRef('')
  const key = live
    ? `running:${stats.currentTool?.id ?? (stats.thinking ? 'thinking' : 'pending')}`
    : `done:${stats.toolCount}:${stats.messageCount}:${stats.failures}:${stats.durationMs ?? ''}`

  useEffect(() => {
    latest.current = stats
  })

  useEffect(() => {
    if (live) {
      seenLive.current = true
      lastFinished.current = ''
      if (stats.running) setAnnouncement(formatTraceAnnouncement(stats))
      return
    }
    if (!seenLive.current) return
    // The last step's end time lands a render after completion; wait for it before speaking.
    const timer = setTimeout(() => {
      const text = formatTraceAnnouncement(latest.current)
      if (text === lastFinished.current) return
      lastFinished.current = text
      setAnnouncement(text)
    }, 0)
    return () => clearTimeout(timer)
  }, [key, live])

  return announcement
}

type ShownStatus = 'running' | 'done' | 'failed'

const statusLabel: Record<ShownStatus, string> = { running: 'Running', done: 'Done', failed: 'Failed' }

const shown = (status: StepStatus): ShownStatus => (status === 'streaming' ? 'running' : status)

function StatusIcon({ status }: { status: ShownStatus }) {
  return (
    <span {...stylex.props(styles.cell)}>
      {status === 'running' ? (
        <Spinner label={statusLabel.running} />
      ) : (
        <span role="img" aria-label={statusLabel[status]} {...stylex.props(styles.status, status === 'failed' ? styles.failed : styles.done)}>
          <Icon name={status === 'failed' ? 'x' : 'check'} tone="inherit" />
        </span>
      )}
    </span>
  )
}

function StepLine({ step }: { step: ToolStep }) {
  const target = stepTarget(step)
  const diffStats = stepDiffStats(step)
  return (
    <span {...stylex.props(styles.row)}>
      <StatusIcon status={shown(step.status)} />
      <span title={stepText(step)} {...stylex.props(styles.text)}>
        <span {...stylex.props(styles.action)}>{step.name}</span>
        {target ? <span {...stylex.props(styles.target)}> {target}</span> : null}
      </span>
      {diffStats ? (
        <span {...stylex.props(styles.diffStats)}>
          {diffStats.added > 0 ? <span {...stylex.props(styles.added)}>+{diffStats.added}</span> : null}
          {diffStats.removed > 0 ? <span {...stylex.props(styles.removed)}>−{diffStats.removed}</span> : null}
        </span>
      ) : null}
      {step.durationMs !== undefined ? <span {...stylex.props(styles.duration)}>{formatDuration(step.durationMs)}</span> : null}
    </span>
  )
}

function ToolStepRow({ step }: { step: ToolStep }) {
  const [open, setOpen] = useState(false)
  const failed = step.status === 'failed'
  return (
    <li data-testid="tool-step" {...stylex.props(styles.step)}>
      {step.output ? (
        <Disclosure
          open={open}
          onOpenChange={setOpen}
          triggerTestId={failed ? 'tool-step-failed' : 'tool-step-trigger'}
          panelTestId="tool-step-panel"
          trigger={<StepLine step={step} />}
        >
          <div {...stylex.props(styles.stepPanel)}>
            <ToolOutput step={step} />
          </div>
        </Disclosure>
      ) : (
        <div {...stylex.props(styles.plainRow)}>
          <StepLine step={step} />
        </div>
      )}
    </li>
  )
}

function ThinkingStepRow({ step }: { step: ThinkingStep }) {
  const [open, setOpen] = useState(false)
  const preview = thinkingPreview(step.text)
  return (
    <li data-testid="thinking-step" {...stylex.props(styles.step)}>
      <Disclosure
        open={open}
        onOpenChange={setOpen}
        triggerTestId="thinking-step-trigger"
        panelTestId="thinking-step-panel"
        trigger={
          <span {...stylex.props(styles.row, styles.proseRow)}>
            <span {...stylex.props(styles.cell, step.streaming && styles.cellLive)}>
              {step.streaming ? <ThinkingIndicator label="Thinking" /> : <span aria-hidden {...stylex.props(styles.dot)} />}
            </span>
            <span {...stylex.props(styles.proseLabel, step.streaming && styles.shimmerText)}>{step.streaming ? 'Thinking…' : 'Thought'}</span>
            {preview ? <span {...stylex.props(styles.prosePreview)}>{preview}</span> : null}
            <span aria-hidden {...stylex.props(styles.cell)}>
              <span {...stylex.props(styles.chevron, open && styles.chevronOpen)}>
                <Icon name="chevron-down" tone="inherit" />
              </span>
            </span>
          </span>
        }
      >
        <div {...stylex.props(styles.stepPanel)}>
          <p {...stylex.props(styles.thoughtBody)}>{step.text}</p>
        </div>
      </Disclosure>
    </li>
  )
}

function MessageStepRow({ step }: { step: MessageStep }) {
  const [open, setOpen] = useState(false)
  const preview = thinkingPreview(step.text)
  return (
    <li data-testid="message-step" {...stylex.props(styles.step)}>
      <Disclosure
        open={open}
        onOpenChange={setOpen}
        triggerTestId="message-step-trigger"
        panelTestId="message-step-panel"
        trigger={
          <span {...stylex.props(styles.row, styles.proseRow)}>
            <span {...stylex.props(styles.cell)}>
              <span aria-hidden {...stylex.props(styles.messageDot)} />
            </span>
            <span {...stylex.props(styles.proseLabel)}>Message</span>
            {preview ? <span {...stylex.props(styles.prosePreview)}>{preview}</span> : null}
            <span aria-hidden {...stylex.props(styles.cell)}>
              <span {...stylex.props(styles.chevron, open && styles.chevronOpen)}>
                <Icon name="chevron-down" tone="inherit" />
              </span>
            </span>
          </span>
        }
      >
        <div {...stylex.props(styles.stepPanel)}>
          <ReplyText text={step.text} streaming={false} />
        </div>
      </Disclosure>
    </li>
  )
}

export interface ToolTraceProps {
  items: readonly TraceItem[]
  /** The trailing trace of a response still streaming: more steps may follow. */
  pending?: boolean
}

export function ToolTrace({ items, pending = false }: ToolTraceProps) {
  const stats = traceStats(items)
  const live = stats.running || pending
  const [open, setOpen] = useState(false)
  const singleThought = items.length === 1 && items[0]?.kind === 'thinking' ? items[0].step : null
  const singleMessage = items.length === 1 && items[0]?.kind === 'message' ? items[0].step : null

  const announcement = useAnnouncement(stats, live)

  return (
    <div data-testid="tool-group" aria-live="off" {...stylex.props(styles.root)}>
      <Disclosure
        inline
        open={open}
        onOpenChange={setOpen}
        triggerTestId="tool-summary"
        panelTestId="tool-panel"
        trigger={
          <span {...stylex.props(styles.row, styles.summary, live && styles.summaryLive)}>
            {live ? (
              <span {...stylex.props(styles.cell, styles.cellLive)}>
                <ThinkingIndicator label={stats.currentTool ? 'Running' : 'Thinking'} />
              </span>
            ) : null}
            <span {...stylex.props(live && styles.shimmerText)}>{formatTraceSummary(stats, items, pending)}</span>
            {stats.failures > 0 && <span {...stylex.props(styles.failed)}> · {stats.failures} failed</span>}
            <span aria-hidden {...stylex.props(styles.cell)}>
              <span {...stylex.props(styles.chevron, open && styles.chevronOpen)}>
                <Icon name="chevron-down" tone="inherit" />
              </span>
            </span>
          </span>
        }
      >
        <div {...stylex.props(styles.rail)}>
          {singleThought ? (
            <p data-testid="thinking-panel" {...stylex.props(styles.thoughtBody)}>
              {singleThought.text}
            </p>
          ) : singleMessage ? (
            <div data-testid="message-panel">
              <ReplyText text={singleMessage.text} streaming={false} />
            </div>
          ) : (
            <ol {...stylex.props(styles.steps)}>
              {items.map((item) =>
                item.kind === 'thinking' ? (
                  <ThinkingStepRow key={item.step.id} step={item.step} />
                ) : item.kind === 'message' ? (
                  <MessageStepRow key={item.step.id} step={item.step} />
                ) : (
                  <ToolStepRow key={item.step.id} step={item.step} />
                ),
              )}
            </ol>
          )}
        </div>
      </Disclosure>
      <span data-testid="tool-live" role="status" aria-live="polite" aria-atomic="true" {...stylex.props(visuallyHidden.root)}>
        {announcement}
      </span>
    </div>
  )
}
