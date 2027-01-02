import type { UsageDay } from '@bangent/protocol'

const dayMs = 24 * 60 * 60_000

/** The heatmap is always this many weeks wide, so it holds its size before the report arrives. */
export const weekCount = 53

export type Level = 0 | 1 | 2 | 3 | 4

/** `YYYY-MM-DD` dates are calendar days: they are read and written at UTC midnight so no zone shifts them. */
const at = (date: string) => Date.parse(`${date}T00:00:00Z`)
const dateOf = (ms: number) => new Date(ms).toISOString().slice(0, 10)

/** The date `days` after `date` (before, when negative). */
export const shiftDay = (date: string, days: number) => dateOf(at(date) + days * dayMs)

/** Week columns from `from` (a Sunday) to `to`, each Sunday to Saturday; days after `to` are `null`. */
export function weeksOf(from: string, to: string): Array<Array<string | null>> {
  const end = at(to)
  return Array.from({ length: weekCount }, (_, week) =>
    Array.from({ length: 7 }, (_, weekday) => {
      const ms = at(from) + (week * 7 + weekday) * dayMs
      return ms <= end ? dateOf(ms) : null
    }),
  )
}

/**
 * Days with tokens in four steps by their quartile among the days with any, so the busiest day is always the darkest and
 * equal days share a step; a day without tokens is 0.
 */
export function levelsOf(days: ReadonlyArray<UsageDay>): Map<string, Level> {
  const used = days.filter((day) => day.tokens.total > 0)
  const sorted = used.map((day) => day.tokens.total).sort((a, b) => a - b)
  const step = (tokens: number): Level => {
    const share = (sorted.lastIndexOf(tokens) + 1) / sorted.length
    return share > 0.75 ? 4 : share > 0.5 ? 3 : share > 0.25 ? 2 : 1
  }
  return new Map(used.map((day) => [day.date, step(day.tokens.total)]))
}

/** A month's short name over the first week that starts in it, unless the next label would crowd it. */
export function monthLabels(weeks: ReadonlyArray<ReadonlyArray<string | null>>, locale: string): Array<{ week: number; label: string }> {
  const format = new Intl.DateTimeFormat(locale, { month: 'short', timeZone: 'UTC' })
  const starts = weeks.flatMap((days, week) => {
    const first = days[0]
    if (first === null || first === undefined) {return []}
    const previous = weeks[week - 1]?.[0]
    return previous && previous.slice(0, 7) === first.slice(0, 7) ? [] : [{ week, label: format.format(at(first)) }]
  })
  return starts.filter((start, index) => (starts[index + 1]?.week ?? Infinity) - start.week >= 3)
}

/** The months in view, counting a week once its day numbers (the column centres) are visible. */
export function visibleMonths(weeks: ReadonlyArray<ReadonlyArray<string | null>>, left: number, right: number, format: Intl.DateTimeFormat): string {
  const first = weeks[Math.max(0, Math.round(left))]?.[0]
  const last = weeks[Math.min(weeks.length, Math.round(right)) - 1]?.filter(Boolean).at(-1)
  return first && last && first <= last ? format.formatRange(at(first), at(last)) : ''
}

/** A day as the reader's language writes it, such as `Dec 2, 2026` or `2026年12月2日`. */
export function dayLabel(locale: string) {
  const format = new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' })
  return (date: string) => format.format(at(date))
}
