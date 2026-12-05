import { color, space } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useLayoutEffect, useRef } from 'react'
import { useI18n } from '../i18n/locale'
import { page } from '../page-styles'
import type { HistoryLocation } from './history-search'
import { MessageList } from './message-list'
import { TranscriptSearchContext } from './transcript-search-context'

const styles = create({
  scroll: {
    position: 'absolute',
    inset: 0,
    overflowY: 'auto',
    overflowX: 'hidden',
    overscrollBehavior: 'contain',
    backgroundColor: color.surface,
  },
  content: { paddingBlock: space.xl },
})

function reveal(container: HTMLElement, target: HTMLElement) {
  const bounds = container.getBoundingClientRect()
  const match = target.getBoundingClientRect()
  container.scrollTop += match.top - bounds.top - (container.clientHeight - match.height) / 2
  if (match.left < bounds.left || match.right > bounds.right) {
    container.scrollLeft += match.left - bounds.left - container.clientWidth / 3
  }
}

export function HistoryMatchView({ location }: { location: HistoryLocation }) {
  const { t } = useI18n()
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const container = ref.current
    const target = container?.querySelector<HTMLElement>('mark[data-search-active="true"]')
    if (!container || !target) {return}
    for (let parent = target.parentElement; parent && parent !== container; parent = parent.parentElement) {
      const style = getComputedStyle(parent)
      if (style.overflowX === 'auto' || style.overflowY === 'auto') {reveal(parent, target)}
    }
    reveal(container, target)
  }, [location])
  return (
    <div ref={ref} role="region" aria-label={t('search.location')} tabIndex={0} data-testid="history-location" {...props(styles.scroll)}>
      <div {...props(page.column, styles.content)}>
        <TranscriptSearchContext value={location.highlight}>
          <MessageList view={location.view} base={location.base} partial />
        </TranscriptSearchContext>
      </div>
    </div>
  )
}
