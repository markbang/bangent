import { Button, Popover } from '@bangent/ui'
import { create, props } from '@stylexjs/stylex'
import { border, breakpoint, color, pointer, space, type } from '@bangent/ui/tokens.stylex'
import type { SessionStats } from '@bangent/protocol'
import { useI18n } from '../i18n/locale'
import { cacheHitRate, contextText, formatCost, formatTokens } from './usage'

const styles = create({
  trigger: {
    paddingInline: space.xs,
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    lineHeight: type.monoLineHeight,
    color: color.ink3,
    whiteSpace: 'nowrap',
    fontVariantNumeric: 'tabular-nums',
    boxSizing: 'border-box',
    flexShrink: 0,
    inlineSize: { default: 'calc(13ch + 2 * 0.25rem)', [breakpoint.compact]: 'calc(5ch + 2 * 0.25rem)', [breakpoint.stack]: 'calc(5ch + 2 * 0.25rem)', [pointer.coarse]: 'calc(5ch + 2 * 0.25rem)' },
    justifyContent: 'flex-end',
  },
  full: {
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    display: { default: 'inline', '@container (max-width: 24em)': 'none' },
  },
  percent: {
    display: { default: 'none', '@container (max-width: 24em)': 'inline' },
  },
  panel: {
    display: 'flex',
    flexDirection: 'column',
    gap: space.xs,
    inlineSize: '12rem',
    maxInlineSize: '100%',
    margin: 0,
    paddingBlock: space.xs,
  },
  row: {
    display: 'flex',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: space.lg,
    paddingInline: space.sm,
  },
  extensions: {
    display: 'grid',
    gap: space.xs,
    marginInline: space.sm,
    marginBlockStart: space.xs,
    paddingBlockStart: space.sm,
    borderBlockStartWidth: border.hairline,
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: color.hairline,
  },
  loads: {
    display: 'grid',
    gap: space.xs,
    maxHeight: '20dvh',
    overflowY: 'auto',
    overflowWrap: 'anywhere',
  },
  term: {
    margin: 0,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink3,
  },
  value: {
    margin: 0,
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    lineHeight: type.monoLineHeight,
    color: color.ink,
    fontVariantNumeric: 'tabular-nums',
  },
})

const empty = '—'

/** Session tokens, speed, cost and cache share, behind the context count so the composer stays quiet. */
export function UsagePopover({ stats, speed, extensions }: {
  stats?: SessionStats
  speed?: number
  extensions?: ReadonlyArray<[string, string]>
}) {
  const { t, locale } = useI18n()
  if (!stats) {return <span aria-hidden="true" {...props(styles.trigger)} />}
  const context = stats.contextUsage
  const contextInfo = context ? contextText(context, t, locale) : undefined
  const hit = cacheHitRate(stats.tokens)
  const rows: Array<[string, string]> = [
    [t('usage.speed'), speed === undefined ? empty : `${Math.round(speed)} tok/s`],
    [t('usage.cacheHit'), hit === null ? empty : `${hit}%`],
    [t('usage.cacheRead'), formatTokens(stats.tokens.cacheRead)],
    [t('usage.cacheWrite'), formatTokens(stats.tokens.cacheWrite)],
    [t('usage.input'), formatTokens(stats.tokens.input)],
    [t('usage.output'), formatTokens(stats.tokens.output)],
    [t('usage.cost'), stats.cost > 0 ? formatCost(stats.cost) : empty],
  ]
  return (
    <Popover
      align="end"
      label={t('usage.title')}
      triggerTestId="context-usage"
      trigger={
        <Button variant="quiet" style={styles.trigger} title={contextInfo?.label ?? t('usage.title')} aria-label={t('usage.title')}>
          <span {...props(styles.full)}>{contextInfo?.full ?? empty}</span>
          <span {...props(styles.percent)}>{contextInfo?.percent ?? empty}</span>
        </Button>
      }
    >
      <dl {...props(styles.panel)}>
        {rows.map(([term, value]) => (
          <div key={term} {...props(styles.row)}>
            <dt {...props(styles.term)}>{term}</dt>
            <dd {...props(styles.value)}>{value}</dd>
          </div>
        ))}
        {extensions?.length ? <div {...props(styles.extensions)}>
          <dt {...props(styles.term)}>{t('usage.extensions')}</dt>
          <dd data-testid="statuses" {...props(styles.value, styles.loads)}>
            {extensions.map(([key, text]) => <span key={key}>{text}</span>)}
          </dd>
        </div> : null}
      </dl>
    </Popover>
  )
}
