import { Button, Dialog, Icon } from '@bangent/ui'
import { border, breakpoint, color, motion, radius, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useState, useSyncExternalStore } from 'react'
import { useI18n } from '../i18n/locale'
import { diffPreviewLimits, foldDiffLines } from './diff-preview'
import type { DiffPreviewLimit } from './diff-preview'
import { renderHighlightedLines, useAutoExpandForSearch, useTranscriptSearch } from './transcript-search-context'
import type { TextMatchOffset } from './history-search'

const compactQuery = breakpoint.compact.replace(/^@media\s+/, '')
const reducedMotion = '@media (prefers-reduced-motion: reduce)'

function subscribeCompact(onChange: () => void) {
  const media = window.matchMedia(compactQuery)
  media.addEventListener('change', onChange)
  return () => media.removeEventListener('change', onChange)
}

/** Restore reading offsets against the actual fold lengths, not a temporary desktop preview. */
export function useDiffLimit(limits: { desktop: DiffPreviewLimit; compact: DiffPreviewLimit } = diffPreviewLimits): DiffPreviewLimit {
  const compact = useSyncExternalStore(subscribeCompact, () => window.matchMedia(compactQuery).matches, () => false)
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
    paddingBlock: space.sm,
    backgroundColor: color.surface,
    borderRadius: radius.sm,
    overflowX: 'auto',
    whiteSpace: 'pre',
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    lineHeight: type.monoLineHeight,
    color: color.ink,
  },
  line: {
    display: 'block',
    minHeight: '1lh',
    paddingInline: space.sm,
    borderInlineStartStyle: 'solid',
    borderInlineStartWidth: border.rule,
    borderInlineStartColor: 'transparent',
  },
  added: { color: color.ok, borderInlineStartColor: color.ok, backgroundColor: color.okWash },
  removed: { color: color.bad, borderInlineStartColor: color.bad, backgroundColor: color.badWash },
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

export function diffLineTone(line: string, inHunk = false): 'meta' | 'added' | 'removed' | null {
  if (!inHunk && (line.startsWith('+++') || line.startsWith('---'))) {return 'meta'}
  if (line.startsWith('@@') || line.startsWith('diff ') || line.startsWith('index ')) {return 'meta'}
  if (line.startsWith('+')) {return 'added'}
  if (line.startsWith('-')) {return 'removed'}
  return null
}

function lineStyle(line: string, inHunk: boolean) {
  const tone = diffLineTone(line, inHunk)
  if (tone === 'meta') {return styles.meta}
  if (tone === 'added') {return styles.added}
  if (tone === 'removed') {return styles.removed}
  return null
}

export function DiffRows({ lines, range }: { lines: ReadonlyArray<string>; range?: TextMatchOffset }) {
  const renderedLines = renderHighlightedLines(lines, range)
  const firstHunk = lines.findIndex((line) => line.startsWith('@@'))
  return lines.map((line, index) => (
    <span key={index} {...props(styles.line, lineStyle(line, firstHunk !== -1 && index > firstHunk))}>
      {renderedLines[index]}
    </span>
  ))
}

function DiffLines({ lines, testId, range }: { lines: ReadonlyArray<string>; testId?: string; range?: TextMatchOffset }) {
  return <pre data-testid={testId} {...props(styles.pre)}><DiffRows lines={lines} range={range} /></pre>
}

export function DiffView({ diff, title, searchTarget }: DiffViewProps) {
  const { t } = useI18n()
  const limit = useDiffLimit(diffPreviewLimits)
  const [expanded, setExpanded] = useState(false)
  const search = useTranscriptSearch()
  const range = search?.diff && search.stepId === searchTarget?.stepId ? search.range : undefined
  const lines = diff.split('\n')
  const preview = foldDiffLines(lines, limit, false)
  useAutoExpandForSearch(expanded, setExpanded, range && preview.foldable && range.end > preview.lines.join('\n').length ? search : null)
  const fold = foldDiffLines(lines, limit, expanded)
  return (
    <div data-folded={fold.foldable && !expanded ? 'true' : 'false'} {...props(styles.root)}>
      <DiffLines lines={fold.lines} testId="diff-preview" {...(range && { range })} />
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
