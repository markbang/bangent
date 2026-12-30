import type { ViewRows } from '@bangent/protocol'

/** Unit coordinates. Cartesian plots share the same zero, including for mixed signs. */
export function chartSeries(rows: ViewRows) {
  const numbers = rows.map(row => Number(row[1]))
  const low = Math.min(0, ...numbers)
  const high = Math.max(0, ...numbers)
  const range = high - low || 1
  const total = numbers.reduce((sum, value) => sum + value, 0)
  let offset = 0
  const points = numbers.map((value, index) => {
    const start = offset
    if (low === 0 && total > 0) {offset += value / total}
    return {
      value, label: rows[index][0], start, end: offset,
      position: numbers.length === 1 ? 0.5 : index / (numbers.length - 1),
      level: (value - low) / range,
    }
  })
  return { zero: -low / range, total, points }
}

function at(turn: number, radius: number) {
  const radians = turn * Math.PI * 2
  return `${100 + Math.sin(radians) * radius} ${100 - Math.cos(radians) * radius}`
}

/** Clockwise from noon. Split a complete turn because coincident arc ends draw nothing. */
export function sector(start: number, end: number, hole: boolean) {
  const mid = (start + end) / 2
  const outer = `M${at(start, 98)} A98 98 0 0 1 ${at(mid, 98)} A98 98 0 0 1 ${at(end, 98)}`
  return hole ? `${outer} L${at(end, 58)} A58 58 0 0 0 ${at(mid, 58)} A58 58 0 0 0 ${at(start, 58)} Z` : `${outer} L100 100 Z`
}
