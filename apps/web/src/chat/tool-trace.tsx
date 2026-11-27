import { Disclosure, visuallyHidden } from '@bangent/ui'
import { border, color, motion, radius, size, space, type } from '@bangent/ui/tokens.stylex'
import * as stylex from '@stylexjs/stylex'
import { useEffect, useRef, useState } from 'react'
import {
  formatDuration,
  formatToolAnnouncement,
  formatToolSummary,
  hasToolResult,
  isToolRunning,
  stepDurationMs,
  stepText,
  toolAction,
  toolGroupStats,
  toolLineCounts,
  toolTarget,
  type ToolGroupBlock,
  type ToolGroupStats,
  type ToolPart,
  type ToolTiming,
  type ToolTimings,
} from './tool-groups'
import { ToolOutput } from './tool-output'

const reducedMotion = '@media (prefers-reduced-motion: reduce)'
const tickMs = 100

const spin = stylex.keyframes({
  from: { transform: 'rotate(0deg)' },
  to: { transform: 'rotate(360deg)' },
})

const styles = stylex.create({
  root: {
    minWidth: 0,
    borderTopWidth: border.hairline,
    borderTopStyle: 'solid',
    borderTopColor: color.hairline,
    borderBottomWidth: border.hairline,
    borderBottomStyle: 'solid',
    borderBottomColor: color.hairline,
  },
  row: {
    display: 'flex',
    alignItems: 'baseline',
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
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
  },
  plainRow: {
    boxSizing: 'border-box',
    display: 'flex',
    alignItems: 'center',
    minHeight: size.control,
    paddingBlock: space.sm,
  },
  cell: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'center',
    flexShrink: 0,
    width: space.lg,
    color: color.ink3,
  },
  chevron: {
    boxSizing: 'border-box',
    display: 'inline-block',
    width: size.dot,
    height: size.dot,
    borderStyle: 'solid',
    borderColor: color.ink2,
    borderWidth: 0,
    borderInlineEndWidth: border.rule,
    borderBottomWidth: border.rule,
    transform: 'rotate(-45deg)',
    transitionProperty: 'transform',
    transitionDuration: { default: motion.fast, [reducedMotion]: '0s' },
    transitionTimingFunction: motion.ease,
  },
  chevronOpen: {
    transform: 'rotate(45deg)',
  },
  spinner: {
    boxSizing: 'border-box',
    display: 'inline-block',
    width: { default: space.md, [reducedMotion]: size.dot },
    height: { default: space.md, [reducedMotion]: size.dot },
    borderWidth: { default: border.rule, [reducedMotion]: 0 },
    borderStyle: 'solid',
    borderColor: color.ink3,
    borderTopColor: { default: 'transparent', [reducedMotion]: color.ink3 },
    borderRadius: radius.pill,
    backgroundColor: { default: 'transparent', [reducedMotion]: color.ink3 },
    animationName: { default: spin, [reducedMotion]: 'none' },
    animationDuration: '800ms',
    animationTimingFunction: 'linear',
    animationIterationCount: 'infinite',
  },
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
  added: { color: color.ok },
  removed: { color: color.bad },
  duration: {
    flexShrink: 0,
    color: color.ink3,
    fontVariantNumeric: 'tabular-nums',
  },
  steps: {
    margin: 0,
    padding: 0,
    listStyle: 'none',
    minWidth: 0,
    borderTopWidth: border.hairline,
    borderTopStyle: 'solid',
    borderTopColor: color.hairline,
  },
  step: { minWidth: 0 },
  stepPanel: {
    minWidth: 0,
    paddingInlineStart: space.xl,
    paddingBottom: space.sm,
  },
})

/** Browser-observed start and end of each step; steps first seen already finished get no timing. */
function useStepTimings(steps: readonly ToolPart[]): { timings: ToolTimings; now: number } {
  const [timings, setTimings] = useState<ToolTimings>(() => new Map())
  const [now, setNow] = useState(() => Date.now())
  const seen = useRef(new Set<string>())
  const current = useRef(timings)
  const running = steps.some(isToolRunning)

  useEffect(() => {
    const at = Date.now()
    let next: Map<string, ToolTiming> | undefined
    for (const step of steps) {
      const id = step.toolCallId
      const timing = current.current.get(id)
      const stepRunning = isToolRunning(step)
      if (!timing) {
        const firstSight = !seen.current.has(id)
        seen.current.add(id)
        if (!firstSight || !stepRunning) continue
        next ??= new Map(current.current)
        next.set(id, { startedAt: at })
      } else if (timing.endedAt === undefined && !stepRunning) {
        next ??= new Map(current.current)
        next.set(id, { ...timing, endedAt: at })
      }
    }
    if (next) {
      current.current = next
      setTimings(next)
      setNow(at)
    }
  }, [steps])

  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => setNow(Date.now()), tickMs)
    return () => clearInterval(timer)
  }, [running])

  return { timings, now }
}

/**
 * Screen-reader text that changes only when the status does: `Running <action>` for each running step,
 * then the finished sentence. A group first seen already finished (history) stays silent.
 */
function useAnnouncement(stats: ToolGroupStats, live: boolean): string {
  const [announcement, setAnnouncement] = useState('')
  const seenLive = useRef(false)
  const latest = useRef(stats)
  const lastFinished = useRef('')
  const key = live ? `running:${stats.currentStep?.toolCallId ?? ''}` : `done:${stats.failures}:${stats.durationMs ?? ''}`

  useEffect(() => {
    latest.current = stats
  })

  useEffect(() => {
    if (live) {
      seenLive.current = true
      lastFinished.current = ''
      if (stats.running) setAnnouncement(formatToolAnnouncement(stats))
      return
    }
    if (!seenLive.current) return
    // The last step's end time lands a render after completion; wait for it before speaking.
    const timer = setTimeout(() => {
      const text = formatToolAnnouncement(latest.current)
      if (text === lastFinished.current) return
      lastFinished.current = text
      setAnnouncement(text)
    }, 0)
    return () => clearTimeout(timer)
  }, [key, live])

  return announcement
}

type StepStatus = 'running' | 'done' | 'failed'

const statusLabel: Record<StepStatus, string> = { running: 'Running', done: 'Done', failed: 'Failed' }

function stepStatus(part: ToolPart): StepStatus {
  if (isToolRunning(part)) return 'running'
  return part.state === 'output-error' ? 'failed' : 'done'
}

function StatusIcon({ status }: { status: StepStatus }) {
  return (
    <span {...stylex.props(styles.cell)}>
      {status === 'running' ? (
        <span role="img" aria-label={statusLabel.running} {...stylex.props(styles.spinner)} />
      ) : (
        <span role="img" aria-label={statusLabel[status]} {...stylex.props(status === 'failed' ? styles.failed : styles.done)}>
          {status === 'failed' ? '✕' : '✓'}
        </span>
      )}
    </span>
  )
}

function StepLine({ part, durationMs }: { part: ToolPart; durationMs: number | undefined }) {
  const target = toolTarget(part)
  const { additions, deletions } = toolLineCounts(part)
  return (
    <span {...stylex.props(styles.row)}>
      <StatusIcon status={stepStatus(part)} />
      <span title={stepText(part)} {...stylex.props(styles.text)}>
        <span {...stylex.props(styles.action)}>{toolAction(part)}</span>
        {target ? <span {...stylex.props(styles.target)}> {target}</span> : null}
        {additions !== undefined ? <span {...stylex.props(styles.added)}> +{additions}</span> : null}
        {deletions !== undefined ? <span {...stylex.props(styles.removed)}> −{deletions}</span> : null}
      </span>
      <span {...stylex.props(styles.duration)}>{formatDuration(durationMs)}</span>
    </span>
  )
}

function ToolStep({ part, durationMs }: { part: ToolPart; durationMs: number | undefined }) {
  const [open, setOpen] = useState(false)
  const failed = part.state === 'output-error'
  return (
    <li data-testid="tool-step" {...stylex.props(styles.step)}>
      {hasToolResult(part) ? (
        <Disclosure
          open={open}
          onOpenChange={setOpen}
          triggerTestId={failed ? 'tool-step-failed' : 'tool-step-trigger'}
          panelTestId="tool-step-panel"
          trigger={<StepLine part={part} durationMs={durationMs} />}
        >
          <div {...stylex.props(styles.stepPanel)}>
            <ToolOutput part={part} title={toolTarget(part) ?? toolAction(part)} />
          </div>
        </Disclosure>
      ) : (
        <div {...stylex.props(styles.plainRow)}>
          <StepLine part={part} durationMs={durationMs} />
        </div>
      )}
    </li>
  )
}

export interface ToolTraceProps {
  block: ToolGroupBlock
  /** The trailing group of a response still streaming: more steps may follow. */
  pending?: boolean
}

export function ToolTrace({ block, pending = false }: ToolTraceProps) {
  const { timings, now } = useStepTimings(block.steps)
  const stats = toolGroupStats(block.steps, timings, now)
  const live = stats.running || pending
  const [manualOpen, setManualOpen] = useState<boolean | null>(null)
  const open = manualOpen ?? live

  const announcement = useAnnouncement(stats, live)

  return (
    <li data-testid="tool-group" aria-live="off" {...stylex.props(styles.root)}>
      <Disclosure
        open={open}
        onOpenChange={setManualOpen}
        triggerTestId="tool-summary"
        panelTestId="tool-panel"
        trigger={
          <span {...stylex.props(styles.row, styles.summary)}>
            <span aria-hidden {...stylex.props(styles.cell)}>
              <span {...stylex.props(styles.chevron, open && styles.chevronOpen)} />
            </span>
            <span {...stylex.props(styles.text)}>{formatToolSummary(stats)}</span>
          </span>
        }
      >
        <ol {...stylex.props(styles.steps)}>
          {block.steps.map((step) => (
            <ToolStep key={step.toolCallId} part={step} durationMs={stepDurationMs(step, timings, now)} />
          ))}
        </ol>
      </Disclosure>
      <span data-testid="tool-live" role="status" aria-live="polite" aria-atomic="true" {...stylex.props(visuallyHidden.root)}>
        {announcement}
      </span>
    </li>
  )
}
