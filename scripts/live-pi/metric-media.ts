import type { Locator } from '@playwright/test'
import { quantity } from './browser-actions'
import { requireThat } from './text'

export type Medium = {
  kind: 'table' | 'chart'
  label: string
  rows: Array<Array<string>>
  geometry: Array<Array<string>>
  firstDataColumn: number
}

// Scope to the answer sheet. A chart's accessible key is a table too, not a second medium.
export async function readMedia(sheet: Locator): Promise<Array<Medium>> {
  const figures = await sheet.locator('figure:visible').evaluateAll(nodes => {
    const visibility = { opacityProperty: true, visibilityProperty: true }
    function visible(node: Element) {
      const box = node.getBoundingClientRect()
      return node.checkVisibility(visibility) && box.width > 0 && box.height > 0
    }
    return nodes.flatMap(figure => {
      const table = figure.querySelector('table')
      if (!table && figure.querySelector('svg[role=img]')) {return []} // Diagram, without chart data.
      const chart = !table?.tHead
      const label = figure.querySelector('figcaption')?.innerText ?? table?.closest('[role=region]')?.getAttribute('aria-label') ?? ''
      const rows = [...table?.rows ?? []].map(row => [...row.cells].map(cell => visible(cell) ? cell.innerText : ''))
      const geometry = [...figure.querySelectorAll('svg')].filter(visible).flatMap(svg =>
        [...svg.querySelectorAll('path,rect,circle,polygon,polyline')].flatMap(shape => visible(shape) ? [[shape.tagName,
          ...shape.getAttributeNames().flatMap(name => /^(d|points|x|y|width|height|cx|cy|r)$/.test(name) ? [`${name}=${shape.getAttribute(name)}`] : [])]] : []))
      return [{ chart, label, rows, geometry, rowHeader: !!table?.tBodies[0]?.rows[0]?.cells[0]?.matches('th'),
        valid: !!table && visible(table) && (!chart || table.getAttribute('aria-label') === label) }]
    })
  })
  return figures.map(({ chart, label, rows, geometry, rowHeader, valid }) => {
    requireThat(valid && !!label.trim() && rows.length > (chart ? 0 : 1) && rows.every(row => row.length === rows[0].length &&
      (chart ? row.length >= 2 && !!row[0].trim() && !!row.at(-1)?.trim() && Number.isFinite(Number(row.at(-1))) :
        row.length > 0 && row.every(cell => cell.trim()))), 'metric-empty')
    return { kind: chart ? 'chart' : 'table', label, rows, geometry, firstDataColumn: chart ? rows[0].length - 1 : Number(rowHeader) }
  })
}

export function sameStructure(before: Array<Medium>, after: Array<Medium>) {
  requireThat(before.length > 0 && before.length === after.length && before.every((item, i) => {
    const next = after[i]
    return item.kind === next.kind && item.label === next.label && item.firstDataColumn === next.firstDataColumn &&
      item.rows.length === next.rows.length && item.rows.every((row, j) => row.length === next.rows[j].length) &&
      (item.kind === 'chart' || Bun.deepEquals(item.rows[0], next.rows[0]))
  }), 'metric-structure')
}

const numberIn = (cell: string) => quantity(cell.trim().replaceAll(/(?<=\d),(?=\d{3}(?:\D|$))/g, ''))
const shape = (medium: Medium) => medium.geometry.map(parts => parts.map(part =>
  part.replaceAll(/-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi, n => String(Number(Number(n).toFixed(6))))))

export function linkage(before: Array<Medium>, after: Array<Medium>) {
  sameStructure(before, after)
  const tables: Array<number> = [], charts: Array<number> = []
  for (const [i, item] of before.entries()) {
    const next = after[i]
    const changed = item.rows.some((row, j) => (item.kind === 'chart' || j > 0) && row.some((text, k) => {
      if (k < item.firstDataColumn) {return false}
      const a = numberIn(text), b = numberIn(next.rows[j][k])
      return Number.isFinite(a) && Number.isFinite(b) && a !== b
    }))
    if (!changed) {continue}
    if (item.kind === 'table') {tables.push(i)}
    else if (item.geometry.length && next.geometry.length && !Bun.deepEquals(shape(item), shape(next))) {charts.push(i)}
  }
  requireThat(!!tables.length || !!charts.length, 'metric-static')
  return { tables, charts }
}
