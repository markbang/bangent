import { describe, expect, test } from 'bun:test'
import type { UsageDay } from '@bangent/protocol'
import { levelsOf, monthLabels, visibleMonths, weekCount, weeksOf } from '../src/usage/calendar'

const day = (date: string, total: number): UsageDay => ({ date, tokens: { input: total, output: 0, cacheRead: 0, cacheWrite: 0, total }, cost: 0, calls: 1 })

describe('usage calendar', () => {
  test('lays out 53 Sunday-first weeks and leaves the days after today empty', () => {
    const weeks = weeksOf('2025-11-30', '2026-12-03')
    expect(weeks).toHaveLength(weekCount)
    expect(weeks[0]).toEqual(['2025-11-30', '2025-12-01', '2025-12-02', '2025-12-03', '2025-12-04', '2025-12-05', '2025-12-06'])
    expect(weeks.at(-1)).toEqual(['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', null, null])
  })

  test('the busiest day is the darkest step and equal days share one', () => {
    expect(levelsOf([day('2026-01-01', 5)])).toEqual(new Map([['2026-01-01', 4]]))
    const levels = levelsOf([day('a', 1), day('b', 2), day('c', 2), day('d', 30), day('e', 0)])
    expect([...levels]).toEqual([['a', 1], ['b', 3], ['c', 3], ['d', 4]])
  })

  test('numbered weeks include a midweek New Year and stop at the last reported day', () => {
    const format = new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'short', timeZone: 'UTC' })
    const weeks = weeksOf('2025-12-28', '2026-12-29')
    expect(visibleMonths(weeks, 0, 1, format)).toMatch(/Dec 2025.*Jan 2026/)
    expect(visibleMonths(weeks, 45.6, 53, format)).toMatch(/Nov.*Dec.*2026/)
    expect(visibleMonths(weeks, 48.2, 53, format)).toMatch(/Nov.*Dec.*2026/)
    expect(visibleMonths(weeks, 48.8, 53, format)).toBe('Dec 2026')
    const zh = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', timeZone: 'UTC' })
    expect(visibleMonths(weeks, 48.8, 53, zh)).toBe('2026年12月')
    expect(visibleMonths(weeks, 37.4, 53, zh)).toMatch(/9.*12/)
  })

  test('names each month over its first week, skipping one crowded by the next', () => {
    const labels = monthLabels(weeksOf('2025-11-30', '2026-12-03'), 'en-US')
    expect(labels[0]).toEqual({ week: 1, label: 'Dec' })
    expect(labels.map((label) => label.label)).toEqual(['Dec', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov'])
  })
})
