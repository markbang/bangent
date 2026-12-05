import { Button, Dialog, Icon } from '@bangent/ui'
import { breakpoint, color, motion, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useEffect, useState } from 'react'
import { useI18n } from '../i18n/locale'
import { diffPreviewLimits, foldDiffLines } from './diff-preview'
import type { DiffPreviewLimit } from './diff-preview'
import { renderHighlightedLines, useAutoExpandForSearch, useTranscriptSearch } from './transcript-search-context'
import type { TranscriptSearchContextValue } from './transcript-search-context'

const compactQuery = breakpoint.compact.replace(/^@media\s+/, '')
const reducedMotion = '@media (prefers-reduced-motion: reduce)'

/** Preview length follows the viewport; SSR renders the desktop length. */
export function useDiffLimit(limits: { desktop: DiffPreviewLimit; compact: DiffPreviewLimit } = diffPreviewLimits): DiffPreviewLimit {
  const [compact, setCompact] = useState(false)
  useEffect(() => {
    const media = window.matchMedia(compactQuery)
    const update = () => setCompact(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  return compact ? limits.compact : limits.desktop
}

export interface DiffViewProps {
  diff: string
  title: string
  searchTarget?: { blockId: string; stepId: string }
}

const styles = create({
  root: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: space.sm,
    width: '100%',
    maxWidth: '100%',
    minWidth: 0,
  },
  pre: {
    boxSizing: 'border-box',
    width: '100%',
    maxWidth: '100%',
    minWidth: 0,
    margin: 0,
    overflowX: 'auto',
    whiteSpace: 'pre',
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    lineHeight: type.monoLineHeight,
    color: color.ink,
  },
  line: {
    display: 'block',
  },
  added: { color: color.ok },
  removed: { color: color.bad },
  meta: { color: color.ink3 },
  actions: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: space.sm,
    maxWidth: '100%',
  },
  toggle: {
    paddingInline: space.sm,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink2,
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
})

export function diffLineTone(line: string): 'meta' | 'added' | 'removed' | null {
  if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@') || line.startsWith('diff ') || line.startsWith('index ')) {return 'meta'}
  if (line.startsWith('+')) {return 'added'}
  if (line.startsWith('-')) {return 'removed'}
  return null
}

function lineStyle(line: string) {
  const tone = diffLineTone(line)
  if (tone === 'meta') {return styles.meta}
  if (tone === 'added') {return styles.added}
  if (tone === 'removed') {return styles.removed}
  return null
}

function DiffLines({
  lines,
  testId,
  search,
  searchTarget,
}: {
  lines: ReadonlyArray<string>
  testId?: string
  search?: TranscriptSearchContextValue | null
  searchTarget?: { blockId: string; stepId: string }
}) {
  const renderedLines = renderHighlightedLines(
    lines,
    search ?? null,
    searchTarget?.blockId,
    searchTarget ? `tool-diff:${searchTarget.stepId}` : undefined,
  )
  return (
    <pre data-testid={testId} {...props(styles.pre)}>
      {lines.map((line, index) => (
        <span key={index} {...props(styles.line, lineStyle(line))}>
          {renderedLines[index]}
        </span>
      ))}
    </pre>
  )
}

export function DiffView({ diff, title, searchTarget }: DiffViewProps) {
  const { t } = useI18n()
  const limit = useDiffLimit(diffPreviewLimits)
  const [expanded, setExpanded] = useState(false)
  const search = useTranscriptSearch()
  const shouldAutoExpand = Boolean(
    searchTarget
    && search?.activeMatch?.expand.diff
    && search.activeMatch.expand.blockId === searchTarget.blockId
    && search.activeMatch.expand.stepId === searchTarget.stepId,
  )
  useAutoExpandForSearch(expanded, setExpanded, shouldAutoExpand, search)
  const lines = diff.split('\n')
  const fold = foldDiffLines(lines, limit, expanded)
  return (
    <div data-folded={fold.foldable && !expanded ? 'true' : 'false'} {...props(styles.root)}>
      <DiffLines lines={fold.lines} testId="diff-preview" search={search} {...(searchTarget && { searchTarget })} />
      {fold.foldable ? (
        <div {...props(styles.actions)}>
          <Button
            variant="quiet"
            data-testid="diff-toggle"
            aria-expanded={expanded}
            style={styles.toggle}
            onClick={() => setExpanded((open) => !open)}
          >
            <span aria-hidden="true" {...props(styles.chevron, expanded && styles.chevronOpen)}>
              <Icon name="chevron-down" tone="inherit" />
            </span>
            {expanded ? t('transcript.collapseDiff') : t('transcript.expandDiff', { count: fold.hiddenCount })}
          </Button>
          <Dialog
            wide
            triggerVariant="text"
            triggerLabel={t('files.openPanel')}
            trigger={
              <>
                <Icon name="arrow-up-right" />
                {t('files.openPanel')}
              </>
            }
            title={title}
            closeLabel={t('common.close')}
            testIds={{ trigger: 'diff-open', popup: 'diff-panel', close: 'diff-close' }}
          >
            <DiffLines lines={lines} />
          </Dialog>
        </div>
      ) : null}
    </div>
  )
}
