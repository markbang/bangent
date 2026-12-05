import { Button, IconButton, TextInput, visuallyHidden } from '@bangent/ui'
import { border, color, pointer, size, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import type { KeyboardEvent, Ref } from 'react'
import { useI18n } from '../i18n/locale'
import { page } from '../page-styles'

const styles = create({
  strip: {
    flexShrink: 0,
    backgroundColor: color.paper,
    borderTopWidth: border.hairline,
    borderTopStyle: 'solid',
    borderTopColor: color.hairline,
    borderBottomWidth: border.hairline,
    borderBottomStyle: 'solid',
    borderBottomColor: color.hairline,
  },
  bar: {
    display: 'flex',
    alignItems: 'center',
    gap: space.sm,
    paddingBlock: space.sm,
  },
  inputWrap: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minWidth: 0,
  },
  count: {
    flexShrink: 0,
    fontFamily: type.monoFont,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink3,
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
  },
  unavailable: { opacity: 0.6, cursor: 'default' },
  statusRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.sm,
    minBlockSize: { default: '2rem', [pointer.coarse]: size.touchTarget },
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink2,
  },
  controls: {
    display: 'flex',
    alignItems: 'center',
    flexShrink: 0,
    gap: space.xs,
  },
})

export interface TranscriptSearchBarProps {
  query: string
  activeIndex: number
  total: number
  phase: 'idle' | 'scanning' | 'paused' | 'done' | 'stale' | 'failed' | 'refreshing' | 'invalid'
  segmented: boolean
  locating: boolean
  locationFailed: boolean
  atLocation: boolean
  inputRef: Ref<HTMLInputElement>
  onQueryChange: (next: string) => void
  onPrevious: () => void
  onNext: () => void
  onClose: () => void
  onRetry: () => void
  onContinue: () => void
  onReturn: () => void
}

export function TranscriptSearchBar({
  query,
  activeIndex,
  total,
  phase,
  segmented,
  locating,
  locationFailed,
  atLocation,
  inputRef,
  onQueryChange,
  onPrevious,
  onNext,
  onClose,
  onRetry,
  onContinue,
  onReturn,
}: TranscriptSearchBarProps) {
  const { t } = useI18n()
  const showCount = total > 0 || phase === 'done'
  const countText = showCount ? `${activeIndex + 1} / ${total}` : ''
  const status = phase === 'stale' ? t('search.stale')
    : phase === 'refreshing' ? t('search.refreshing')
    : phase === 'failed' ? t('search.failed')
    : phase === 'invalid' ? t('search.invalidQuery')
    : locationFailed ? t('search.locationFailed')
    : locating ? t('search.locating')
    : phase === 'scanning' ? t('search.scanning')
    : phase === 'paused' ? t(total === 0 ? 'search.emptyBatch' : 'search.batch')
    : phase === 'done' && segmented ? t(total === 0 ? 'search.end' : 'search.lastBatch')
    : phase === 'done' && total === 0 ? t('search.noMatches') : ''

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) {return}
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onClose()
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      if (total > 0) {
        if (event.shiftKey) {onPrevious()}
        else {onNext()}
      }
    }
  }

  return (
    <div
      role="search"
      aria-label={t('search.label')}
      data-testid="transcript-search-bar"
      {...props(styles.strip)}
    >
      <div {...props(page.column, styles.bar)}>
        <div {...props(styles.inputWrap)}>
          <TextInput
            label={t('search.placeholder')}
            hideLabel
            autoComplete="off"
            placeholder={t('search.placeholder')}
            testId="transcript-search-input"
            inputRef={inputRef}
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            onKeyDown={onKeyDown}
          />
        </div>
        {showCount ? (
          <span
            data-testid="transcript-search-count"
            aria-hidden="true"
            {...props(styles.count)}
          >
            {countText}
          </span>
        ) : null}
        <div {...props(styles.controls)}>
          <IconButton
            data-testid="transcript-search-prev"
            name="arrow-up"
            label={t('search.previous')}
            aria-disabled={total === 0}
            style={total === 0 && styles.unavailable}
            onClick={onPrevious}
          />
          <IconButton
            data-testid="transcript-search-next"
            name="arrow-down"
            label={t('search.next')}
            aria-disabled={total === 0}
            style={total === 0 && styles.unavailable}
            onClick={onNext}
          />
          <IconButton
            data-testid="transcript-search-close"
            name="x"
            label={t('search.close')}
            onClick={onClose}
          />
        </div>
      </div>
      <div {...props(page.column, styles.statusRow)}>
        <span role="status">
          <span data-testid="transcript-search-status">{status}</span>
          {(phase === 'done' || phase === 'paused') && total > 0 && !locating && !locationFailed ? (
            <span {...props(visuallyHidden.root)}>{` ${activeIndex < 0 ? t('search.matches', { total }) : t('search.position', { current: activeIndex + 1, total })}`}</span>
          ) : null}
        </span>
        <div {...props(styles.controls)}>
          {phase === 'stale' || phase === 'failed' || locationFailed ? (
            <Button variant="quiet" onClick={onRetry} data-testid="transcript-search-retry">{t(phase === 'stale' ? 'search.refresh' : 'common.retry')}</Button>
          ) : null}
          {atLocation ? <Button variant="quiet" onClick={onReturn} data-testid="transcript-search-return">{t('search.return')}</Button> : null}
          {phase === 'paused' && !atLocation && !locationFailed && !locating ? (
            <Button variant="quiet" onClick={onContinue}>{t('search.continue')}</Button>
          ) : null}
        </div>
      </div>
    </div>
  )
}
