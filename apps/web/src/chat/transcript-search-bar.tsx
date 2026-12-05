import { IconButton, TextInput } from '@bangent/ui'
import { border, color, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import type { KeyboardEvent, Ref } from 'react'
import { useI18n } from '../i18n/locale'
import { page } from '../page-styles'
import { formatSearchCount } from './transcript-search'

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
  inputRef: Ref<HTMLInputElement>
  onQueryChange: (next: string) => void
  onPrevious: () => void
  onNext: () => void
  onClose: () => void
}

export function TranscriptSearchBar({
  query,
  activeIndex,
  total,
  inputRef,
  onQueryChange,
  onPrevious,
  onNext,
  onClose,
}: TranscriptSearchBarProps) {
  const { t } = useI18n()
  const hasQuery = query.trim().length > 0
  const countText = hasQuery ? formatSearchCount(activeIndex, total) : ''

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) {return}
    if (event.key === 'Escape') {
      event.preventDefault()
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
        {hasQuery ? (
          <span
            data-testid="transcript-search-count"
            role="status"
            aria-live="polite"
            aria-atomic="true"
            aria-label={total === 0 ? t('search.noMatches') : countText}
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
            disabled={total === 0}
            onClick={onPrevious}
          />
          <IconButton
            data-testid="transcript-search-next"
            name="arrow-down"
            label={t('search.next')}
            disabled={total === 0}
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
    </div>
  )
}
