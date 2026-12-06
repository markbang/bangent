import { focusRing } from '@bangent/ui'
import { border, color, size, space, type } from '@bangent/ui/tokens.stylex'
import type { UsageDay, UsageReport } from '@bangent/protocol'
import { create, props } from '@stylexjs/stylex'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { formatTokens } from '../chat/usage'
import { costText } from './cost'
import type { Translate } from '../i18n/translate'
import { dayLabel, levelsOf, monthLabels, shiftDay, weekCount, weeksOf } from './calendar'
import type { Level } from './calendar'

const styles = create({
  frame: {
    position: 'relative',
    width: '100%',
    maxWidth: '100%',
  },
  scroller: {
    maxWidth: '100%',
    overflowX: 'auto',
    overscrollBehaviorX: 'contain',
    scrollPaddingInlineStart: space.x3l,
    paddingBlock: space.xs,
  },
  grid: {
    display: 'grid',
    gridTemplateColumns: 'max-content',
    gridTemplateRows: space.lg,
    gridAutoColumns: size.heatCell,
    gridAutoRows: size.heatCell,
    gap: size.heatGap,
    width: 'max-content',
  },
  axis: {
    color: color.ink2,
    fontSize: type.captionSize,
    lineHeight: space.lg,
    whiteSpace: 'nowrap',
  },
  monthEnd: { justifySelf: 'end' },
  /** Covers the sticky weekday column full-height and anchors the left-edge fade when older weeks lie off-screen. */
  weekdayRail: {
    position: 'sticky',
    insetInlineStart: 0,
    gridColumn: 1,
    gridRow: '1 / -1',
    zIndex: 1,
    pointerEvents: 'none',
    backgroundColor: color.paper,
  },
  fadeStart: {
    position: 'absolute',
    insetBlock: 0,
    insetInlineStart: '100%',
    width: space.xl,
    pointerEvents: 'none',
    backgroundImage: `linear-gradient(to right, ${color.paper}, color-mix(in srgb, ${color.paper} 0%, transparent))`,
  },
  fadeEnd: {
    position: 'absolute',
    insetBlock: 0,
    insetInlineEnd: 0,
    width: space.xl,
    zIndex: 2,
    pointerEvents: 'none',
    backgroundImage: `linear-gradient(to left, ${color.paper}, color-mix(in srgb, ${color.paper} 0%, transparent))`,
  },
  /** Stays in view while a narrow screen scrolls the weeks. */
  weekday: {
    position: 'sticky',
    insetInlineStart: 0,
    gridColumn: 1,
    zIndex: 2,
    alignSelf: 'center',
    paddingInlineEnd: size.heatGap,
    lineHeight: size.heatCell,
  },
  cell: {
    display: 'block',
    width: size.heatCell,
    height: size.heatCell,
    padding: 0,
    borderWidth: 0,
    borderRadius: border.rule,
    cursor: 'default',
  },
  selected: {
    boxShadow: `inset 0 0 0 ${border.hairline} ${color.ink}`,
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
  readout: { fontFamily: type.monoFont, fontVariantNumeric: 'tabular-nums' },
  legend: { display: 'flex', alignItems: 'center', gap: size.heatGap },
  legendWord: { paddingInline: space.xs },
})

const fills = create({
  0: { backgroundColor: color.surface2 },
  1: { backgroundColor: color.heat1 },
  2: { backgroundColor: color.heat2 },
  3: { backgroundColor: color.heat3 },
  4: { backgroundColor: color.heat4 },
})

const levels: Array<Level> = [0, 1, 2, 3, 4]
/** Columns are weeks and rows weekdays, so left and right move a week, up and down a day. */
const arrowSteps = new Map([['ArrowLeft', -7], ['ArrowRight', 7], ['ArrowUp', -1], ['ArrowDown', 1]])

/** Monday, Wednesday and Friday of a week that starts on Sunday, 4 January 2026. */
const labelledWeekdays = [1, 3, 5]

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
  const byDate = useMemo(() => new Map(report?.days.map((day) => [day.date, day])), [report])
  const level = useMemo(() => levelsOf(report?.days ?? []), [report])
  const months = useMemo(() => (weeks ? monthLabels(weeks, locale) : []), [weeks, locale])
  const weekdayFormat = useMemo(() => new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' }), [locale])
  const [selected, setSelected] = useState<string>()
  const [scrollEdge, setScrollEdge] = useState({ start: false, end: false })
  const current = selected ?? report?.to

  const syncScroll = useCallback(() => {
    const element = scroller.current
    if (!element) {return}
    const start = element.scrollLeft > 1
    const end = element.scrollWidth - element.clientWidth - element.scrollLeft > 1
    setScrollEdge((prev) => (prev.start === start && prev.end === end ? prev : { start, end }))
  }, [])

  useEffect(() => {
    const element = scroller.current
    if (!element) {return}
    if (report) {element.scrollLeft = element.scrollWidth}
    syncScroll()
    if (typeof ResizeObserver === 'undefined') {return}
    const observer = new ResizeObserver(syncScroll)
    observer.observe(element)
    return () => observer.disconnect()
  }, [report, syncScroll])

  function move(event: KeyboardEvent<HTMLDivElement>) {
    if (!report || !current) {return}
    const step = arrowSteps.get(event.key)
    const target = event.key === 'Home' ? report.from : event.key === 'End' ? report.to : step === undefined ? undefined : shiftDay(current, step)
    if (target === undefined) {return}
    event.preventDefault()
    if (target < report.from || target > report.to) {return}
    setSelected(target)
    scroller.current?.querySelector<HTMLButtonElement>(`[data-date="${target}"]`)?.focus()
  }

  return (
    <>
      <div {...props(styles.frame)}>
        <div
          ref={scroller}
          role="group"
          aria-label={t('usageReport.heatmap')}
          data-testid="usage-heatmap"
          data-scroll-start={scrollEdge.start ? 'true' : undefined}
          data-scroll-end={scrollEdge.end ? 'true' : undefined}
          onScroll={syncScroll}
          onKeyDown={move}
          {...props(styles.scroller)}
        >
          <div {...props(styles.grid)}>
            <span aria-hidden="true" {...props(styles.weekdayRail)}>
              {scrollEdge.start ? <span data-testid="usage-heatmap-fade-start" {...props(styles.fadeStart)} /> : null}
            </span>
            {months.map(({ week, label }) => {
              // A month starting in the last two weeks can be wider than the tracks left for its label.
              const atEnd = week >= weekCount - 2
              return (
                <span key={week} aria-hidden {...props(styles.axis, atEnd && styles.monthEnd)} style={{ gridRow: 1, gridColumn: atEnd ? weekCount + 1 : week + 2 }}>
                  {label}
                </span>
              )
            })}
            {labelledWeekdays.map((weekday) => (
              <span key={weekday} aria-hidden {...props(styles.axis, styles.weekday)} style={{ gridRow: weekday + 2 }}>
                {weekdayFormat.format(Date.UTC(2026, 0, 4 + weekday))}
              </span>
            ))}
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
                        aria-label={describe(date, byDate.get(date), t, locale)}
                        onPointerEnter={() => setSelected(date)}
                        onFocus={() => setSelected(date)}
                        {...props(styles.cell, fills[level.get(date) ?? 0], date === selected && styles.selected, focusRing.ring)}
                        style={{ gridRow: weekday + 2, gridColumn: week + 2 }}
                      />,
                    ]
                  }),
                )
              : Array.from({ length: weekCount * 7 }, (_, index) => (
                  <span key={index} aria-hidden {...props(styles.cell, fills[0])} style={{ gridRow: (index % 7) + 2, gridColumn: Math.floor(index / 7) + 2 }} />
                ))}
          </div>
        </div>
        {scrollEdge.end ? <span aria-hidden="true" data-testid="usage-heatmap-fade-end" {...props(styles.fadeEnd)} /> : null}
      </div>
      <div {...props(styles.footer)}>
        <span data-testid="usage-day" {...props(styles.readout)}>{report && current ? describe(current, byDate.get(current), t, locale) : ' '}</span>
        <span aria-hidden {...props(styles.legend)}>
          <span {...props(styles.legendWord)}>{t('usageReport.less')}</span>
          {levels.map((step) => <span key={step} {...props(styles.cell, fills[step])} />)}
          <span {...props(styles.legendWord)}>{t('usageReport.more')}</span>
        </span>
      </div>
    </>
  )
}
