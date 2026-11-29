import { Disclosure, Icon, Spinner, visuallyHidden } from '@bangent/ui'
import { color, motion, size, space, type } from '@bangent/ui/tokens.stylex'
import * as stylex from '@stylexjs/stylex'
import { useEffect, useRef, useState } from 'react'
import {
  formatDuration,
  formatToolAnnouncement,
  formatToolSummary,
  stepTarget,
  stepText,
  toolGroupStats,
  type StepStatus,
  type ToolGroupStats,
  type ToolStep,
} from './transcript'
import { ToolOutput } from './tool-output'

const reducedMotion = '@media (prefers-reduced-motion: reduce)'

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
    width: size.icon,
    color: color.ink3,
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
  duration: {
    flexShrink: 0,
    color: color.ink3,
    fontVariantNumeric: 'tabular-nums',
  },
  steps: {
    margin: 0,
    paddingBlock: space.xs,
    paddingInlineStart: space.md,
    listStyle: 'none',
    minWidth: 0,
  },
  step: { minWidth: 0 },
  stepPanel: {
    minWidth: 0,
    paddingInlineStart: space.xl,
    paddingBottom: space.sm,
  },
})

/**
 * Screen-reader text that changes only when the status does: `Running <action>` for each running step,
 * then the finished sentence. A group first seen already finished (history) stays silent.
 */
function useAnnouncement(stats: ToolGroupStats, live: boolean): string {
  const [announcement, setAnnouncement] = useState('')
  const seenLive = useRef(false)
  const latest = useRef(stats)
  const lastFinished = useRef('')
  const key = live ? `running:${stats.current?.id ?? ''}` : `done:${stats.failures}:${stats.durationMs ?? ''}`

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
  return (
    <span {...stylex.props(styles.row)}>
      <StatusIcon status={shown(step.status)} />
      <span title={stepText(step)} {...stylex.props(styles.text)}>
        <span {...stylex.props(styles.action)}>{step.name}</span>
        {target ? <span {...stylex.props(styles.target)}> {target}</span> : null}
      </span>
      <span {...stylex.props(styles.duration)}>{formatDuration(step.durationMs)}</span>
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

export interface ToolTraceProps {
  steps: readonly ToolStep[]
  /** The trailing group of a response still streaming: more steps may follow. */
  pending?: boolean
}

export function ToolTrace({ steps, pending = false }: ToolTraceProps) {
  const stats = toolGroupStats(steps)
  const live = stats.running || pending
  const [manualOpen, setManualOpen] = useState<boolean | null>(null)
  const open = manualOpen ?? live

  const announcement = useAnnouncement(stats, live)

  return (
    <div data-testid="tool-group" aria-live="off" {...stylex.props(styles.root)}>
      <Disclosure
        open={open}
        onOpenChange={setManualOpen}
        triggerTestId="tool-summary"
        panelTestId="tool-panel"
        trigger={
          <span {...stylex.props(styles.row, styles.summary)}>
            <span>{formatToolSummary(stats, steps)}</span>
            {stats.failures > 0 && <span {...stylex.props(styles.failed)}> · {stats.failures} failed</span>}
            <span aria-hidden {...stylex.props(styles.cell)}>
              <span {...stylex.props(styles.chevron, open && styles.chevronOpen)}>
                <Icon name="chevron-down" tone="inherit" />
              </span>
            </span>
          </span>
        }
      >
        <ol {...stylex.props(styles.steps)}>
          {steps.map((step) => (
            <ToolStepRow key={step.id} step={step} />
          ))}
        </ol>
      </Disclosure>
      <span data-testid="tool-live" role="status" aria-live="polite" aria-atomic="true" {...stylex.props(visuallyHidden.root)}>
        {announcement}
      </span>
    </div>
  )
}
