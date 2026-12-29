import { focusRing } from '@bangent/ui'
import { border, color, focus, pointer, radius, size, space, type } from '@bangent/ui/tokens.stylex'
import type { UsageDay, UsageReport } from '@bangent/protocol'
import { create, props } from '@stylexjs/stylex'
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { formatTokens } from '../chat/usage'
import { costText } from './cost'
import type { Translate } from '../i18n/translate'
import { dayLabel, levelsOf, monthLabels, shiftDay, visibleMonths, weekCount, weeksOf } from './calendar'
import type { Level } from './calendar'

const styles = create({
  frame: {
    position: 'relative',
    display: 'flex',
    width: '100%',
  },
  scroller: {
    minWidth: 0,
    flexGrow: 1,
    overflowX: 'auto',
    overscrollBehaviorX: 'contain',
    scrollPaddingInline: space.md,
  },
  grid: {
    display: 'grid',
    gridTemplateRows: {
      default: `${space.lg} repeat(7, ${size.heatCell})`,
      [pointer.coarse]: `${space.lg} repeat(7, ${size.touchTarget})`,
    },
    gridAutoColumns: { default: size.heatCell, [pointer.coarse]: size.touchTarget },
    gap: { default: size.heatGap, [pointer.coarse]: 0 },
    width: 'max-content',
    paddingBlock: space.xs,
  },
  axis: {
    color: color.ink2,
    fontSize: type.captionSize,
    lineHeight: space.lg,
    whiteSpace: 'nowrap',
  },
  month: { display: { default: 'block', [pointer.coarse]: 'none' }, justifySelf: 'start' },
  monthEnd: { justifySelf: 'end' },
  range: { position: 'absolute', insetBlockStart: space.xs, insetInlineStart: 0 },
  first: { display: 'block', fontFamily: type.font, fontWeight: type.headingWeight },
  weekdayRail: {
    position: 'relative',
    gridTemplateColumns: 'max-content',
    minWidth: space.x2l,
    flexShrink: 0,
    paddingInlineEnd: space.xs,
  },
  fadeStart: {
    position: 'absolute',
    insetBlock: 0,
    insetInlineStart: '100%',
    width: { default: space.xl, [pointer.coarse]: space.sm },
    pointerEvents: 'none',
    backgroundImage: `linear-gradient(to right, ${color.paper}, color-mix(in srgb, ${color.paper} 0%, transparent))`,
  },
  fadeEnd: {
    position: 'absolute',
    insetBlock: 0,
    insetInlineEnd: 0,
    width: { default: space.xl, [pointer.coarse]: space.sm },
    zIndex: 2,
    pointerEvents: 'none',
    backgroundImage: `linear-gradient(to left, ${color.paper}, color-mix(in srgb, ${color.paper} 0%, transparent))`,
  },
  weekday: { alignSelf: 'center', gridColumn: 1 },
  touchOnly: { display: { default: 'none', [pointer.coarse]: 'block' } },
  swatch: { width: size.heatCell, height: size.heatCell, borderRadius: border.rule },
  cell: {
    appearance: 'none',
    WebkitTapHighlightColor: 'transparent',
    boxSizing: 'border-box',
    width: '100%',
    height: '100%',
    padding: 0,
    borderWidth: { default: 0, [pointer.coarse]: space.xs },
    borderStyle: 'solid',
    borderColor: 'transparent',
    borderRadius: { default: border.rule, [pointer.coarse]: radius.lg },
    backgroundClip: 'padding-box',
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    lineHeight: 1.15,
    fontVariantNumeric: 'tabular-nums',
    cursor: 'pointer',
    outlineOffset: { default: 0, [pointer.coarse]: `calc(-1 * ${focus.width})` },
    ':active': { boxShadow: `inset 0 0 0 ${border.rule} currentColor` },
  },
  selected: {
    boxShadow: `inset 0 0 0 ${border.hairline} currentColor`,
    fontWeight: type.headingWeight,
  },
  footer: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    columnGap: space.lg,
    rowGap: space.xs,
    width: '100%',
    minHeight: space.xl,
    color: color.ink2,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
  },
  readout: { fontFamily: type.monoFont, fontVariantNumeric: 'tabular-nums', color: color.ink, textWrap: 'balance', overflowWrap: 'anywhere' },
  legend: { display: 'flex', alignItems: 'center', gap: size.heatGap, marginInlineStart: 'auto' },
  legendWord: { paddingInline: space.xs },
})

const fills = create({
  0: { backgroundColor: color.surface2, color: color.ink2 },
  1: { backgroundColor: color.heat1, color: color.ink },
  2: { backgroundColor: color.heat2, color: color.ink },
  3: { backgroundColor: color.heat3, color: color.surface },
  4: { backgroundColor: color.heat4, color: color.surface },
})

const levels: Array<Level> = [0, 1, 2, 3, 4]
/** Columns are weeks and rows weekdays, so left and right move a week, up and down a day. */
const arrowSteps = new Map([['ArrowLeft', -7], ['ArrowRight', 7], ['ArrowUp', -1], ['ArrowDown', 1]])

const weekdays = [0, 1, 2, 3, 4, 5, 6]

function describe(date: string, day: UsageDay | undefined, t: Translate, locale: string): string {
  const when = dayLabel(date, locale)
  if (!day) {return t('usageReport.noDay', { date: when })}
  return t('usageReport.day', { date: when, tokens: formatTokens(day.tokens.total), cost: costText(day.cost), calls: day.calls })
}

/**
 * Tokens per day over 53 weeks, a column per week. Every day is a button in one tab stop: arrows move by day and week, and
 * the line under the grid reads out the day under the pointer or focus, today until then.
 */
export function Heatmap({ report, t, locale }: { report: UsageReport | undefined; t: Translate; locale: string }) {
  const scroller = useRef<HTMLDivElement>(null)
  const weeks = useMemo(() => (report ? weeksOf(report.from, report.to) : undefined), [report])
  const labels = useMemo(() => {
    const byDate = new Map(report?.days.map((day) => [day.date, day]))
    const result = new Map<string, string>()
    for (const date of weeks?.flat() ?? []) {
      if (date) {result.set(date, describe(date, byDate.get(date), t, locale))}
    }
    return result
  }, [report, weeks, t, locale])
  const level = useMemo(() => levelsOf(report?.days ?? []), [report])
  const months = useMemo(() => (weeks ? monthLabels(weeks, locale) : []), [weeks, locale])
  const monthFormat = useMemo(() => new Intl.DateTimeFormat(locale, { month: 'short', timeZone: 'UTC' }), [locale])
  const rangeFormat = useMemo(() => new Intl.DateTimeFormat(locale, { year: 'numeric', month: locale === 'zh-CN' ? 'long' : 'short', timeZone: 'UTC' }), [locale])
  const weekdayFormat = useMemo(() => new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' }), [locale])
  const [selected, setSelected] = useState<string>()
  const [hovered, setHovered] = useState<string>()
  const [scrollEdge, setScrollEdge] = useState({ start: false, end: false, range: '' })
  const atLatest = useRef(true)
  const current = selected ?? report?.to
  const shown = hovered ?? current

  const syncScroll = useCallback(() => {
    const element = scroller.current
    if (!element) {return}
    const { scrollLeft, scrollWidth, clientWidth } = element
    const start = scrollLeft > 1
    const end = scrollWidth - clientWidth - scrollLeft > 1
    atLatest.current = !end
    const column = scrollWidth / weekCount
    const range = weeks && column && clientWidth
      ? visibleMonths(weeks, scrollLeft / column, (scrollLeft + clientWidth) / column, rangeFormat)
      : ''
    setScrollEdge((prev) => (prev.start === start && prev.end === end && prev.range === range ? prev : { start, end, range }))
  }, [weeks, rangeFormat])

  useLayoutEffect(() => {
    const element = scroller.current
    if (!element) {return}
    if (report) {element.scrollLeft = element.scrollWidth}
    syncScroll()
    if (typeof ResizeObserver === 'undefined') {return}
    const observer = new ResizeObserver(() => {
      if (atLatest.current) {element.scrollLeft = element.scrollWidth}
      syncScroll()
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [report, syncScroll])

  function move(event: KeyboardEvent<HTMLDivElement>) {
    if (!report || !current || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {return}
    const step = arrowSteps.get(event.key)
    const target = event.key === 'Home' ? report.from : event.key === 'End' ? report.to : step === undefined ? undefined : shiftDay(current, step)
    if (target === undefined || target < report.from || target > report.to) {return}
    event.preventDefault()
    setHovered(undefined)
    const button = scroller.current?.querySelector<HTMLButtonElement>(`[data-date="${target}"]`)
    button?.focus({ preventScroll: true })
    button?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  return (
    <>
      <div {...props(styles.frame)}>
        <div aria-hidden {...props(styles.grid, styles.weekdayRail)}>
          {weekdays.map((weekday) => (
            <span key={weekday} {...props(styles.axis, styles.weekday, weekday % 2 === 0 && styles.touchOnly)} style={{ gridRow: weekday + 2 }}>
              {weekdayFormat.format(Date.UTC(2026, 0, 4 + weekday))}
            </span>
          ))}
          {scrollEdge.start ? <span data-testid="usage-heatmap-fade-start" {...props(styles.fadeStart)} /> : null}
        </div>
        <div
          ref={scroller}
          role="group"
          aria-label={t('usageReport.heatmap')}
          data-testid="usage-heatmap"
          data-scroll-start={scrollEdge.start ? 'true' : undefined}
          data-scroll-end={scrollEdge.end ? 'true' : undefined}
          onScroll={syncScroll}
          onPointerLeave={() => setHovered(undefined)}
          onKeyDown={move}
          {...props(styles.scroller)}
        >
          <div {...props(styles.grid)}>
            {months.map(({ week, label }) => {
              const atEnd = week >= weekCount - 2
              return (
                <span key={week} aria-hidden {...props(styles.axis, styles.month, atEnd && styles.monthEnd)} style={{ gridRow: 1, gridColumn: atEnd ? `${week + 1} / ${weekCount + 1}` : week + 1 }}>
                  {label}
                </span>
              )
            })}
            {weeks
              ? weeks.flatMap((days, week) =>
                  days.flatMap((date, weekday) => {
                    if (date === null) {return []}
                    return [
                      <button
                        key={date}
                        type="button"
                        data-date={date}
                        tabIndex={date === current ? 0 : -1}
                        aria-label={labels.get(date)}
                        onPointerMove={(event) => { if (event.pointerType === 'mouse') {setHovered(date)} }}
                        onFocus={() => { setHovered(undefined); setSelected(date) }}
                        onClick={(event) => event.currentTarget.focus()}
                        {...props(focusRing.ring, styles.cell, fills[level.get(date) ?? 0], date === shown && styles.selected)}
                        style={{ gridRow: weekday + 2, gridColumn: week + 1 }}
                      >
                        <span aria-hidden {...props(styles.touchOnly)}>
                          {date.endsWith('-01') && <span {...props(styles.first)}>{monthFormat.format(Date.parse(date))}</span>}
                          {Number(date.slice(-2))}
                        </span>
                      </button>,
                    ]
                  }),
                )
              : Array.from({ length: weekCount * 7 }, (_, index) => (
                  <span key={index} aria-hidden {...props(styles.cell, fills[0])} style={{ gridRow: (index % 7) + 2, gridColumn: Math.floor(index / 7) + 1 }} />
                ))}
          </div>
        </div>
        {scrollEdge.end ? <span aria-hidden="true" data-testid="usage-heatmap-fade-end" {...props(styles.fadeEnd)} /> : null}
        <span aria-hidden data-testid="usage-months" {...props(styles.axis, styles.touchOnly, styles.range)}>{scrollEdge.range}</span>
      </div>
      <div {...props(styles.footer)}>
        <span data-testid="usage-day" {...props(styles.readout)}>{shown ? labels.get(shown) : ' '}</span>
        <span aria-hidden {...props(styles.legend)}>
          <span {...props(styles.legendWord)}>{t('usageReport.less')}</span>
          {levels.map((step) => <span key={step} {...props(styles.swatch, fills[step])} />)}
          <span {...props(styles.legendWord)}>{t('usageReport.more')}</span>
        </span>
      </div>
    </>
  )
}
