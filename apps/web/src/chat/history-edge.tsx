import { Button, Spinner } from '@bangent/ui'
import type { SessionSnapshot } from '@bangent/sdk'
import { color, size, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { useI18n } from '../i18n/locale'

export type EdgeStatus = 'idle' | 'loading' | 'failed'
/** Where the loaded transcript ends on this side: the Pi index, in one snapshot and revision. */
export type EdgePosition = { snapshot: SessionSnapshot; version: string; index: number }

const samePosition = (a: EdgePosition | undefined, b: EdgePosition) => a?.snapshot === b.snapshot && a.version === b.version && a.index === b.index

/** How many viewport heights ahead of the reader an edge reads its next page. */
const reach = 1.5

const styles = create({
  edge: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
    blockSize: size.control,
    color: color.ink2,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
  },
  failed: { color: color.bad },
})

/** The cached start has the same geometry but no live cursor yet. */
export function HistoryEdgeSpace() {
  return <div aria-hidden="true" {...props(styles.edge)} />
}

/**
 * The end of the loaded transcript. It reads the next page while the reader is still `reach` screens away, once per
 * position `at`; a failed read waits for Retry.
 */
export function HistoryEdge({ side, root, at, status, enabled, onLoad }: {
  side: 'start' | 'end'
  root: RefObject<HTMLElement | null>
  at: EdgePosition
  status: EdgeStatus
  enabled: boolean
  onLoad: () => void
}) {
  const { t } = useI18n()
  const ref = useRef<HTMLDivElement>(null)
  const [seen, setSeen] = useState(0)
  const tried = useRef<EdgePosition>(undefined)

  useEffect(() => {
    const node = ref.current
    const port = root.current
    if (!node || !port) {return}
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {setSeen((count) => count + 1)}
    }, { root: port, rootMargin: `${reach * 100}% 0%` })
    observer.observe(node)
    return () => observer.disconnect()
  }, [root])

  const near = () => {
    const node = ref.current
    const port = root.current
    if (!node || !port) {return false}
    const edge = node.getBoundingClientRect()
    const view = port.getBoundingClientRect()
    const margin = view.height * reach
    return edge.bottom >= view.top - margin && edge.top <= view.bottom + margin
  }

  const load = useEffectEvent(() => {
    if (!enabled || status !== 'idle' || samePosition(tried.current, at) || !near()) {return}
    tried.current = at
    onLoad()
  })
  useEffect(() => { load() }, [seen, enabled, status, at.snapshot, at.version, at.index])

  return (
    <div ref={ref} data-testid={`history-${side}`} data-status={status} {...props(styles.edge)}>
      {status === 'loading' ? <Spinner label={t('transcript.loading')} pattern="pulse" /> : null}
      {status === 'failed' ? (
        <>
          <span {...props(styles.failed)}>{t('transcript.historyFailed')}</span>
          <Button variant="quiet" onClick={onLoad} data-testid={`history-${side}-retry`}>{t('common.retry')}</Button>
        </>
      ) : null}
    </div>
  )
}
