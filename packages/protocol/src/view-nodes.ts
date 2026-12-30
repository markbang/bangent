import { Frame } from './view-expressions'
import type { Line, ViewRows } from './view-expressions'
import { check, number, validBlock, validText, validViewValue } from './view-values'
import type { ViewField, ViewScalar, ViewValue, ViewValues } from './view-values'

export type ViewShape =
  | { kind: 'Rect'; x: number; y: number; w: number; h: number }
  | { kind: 'Line'; x1: number; y1: number; x2: number; y2: number }
  | { kind: 'Circle'; cx: number; cy: number; r: number }
  | { kind: 'SvgText'; x: number; y: number; text: string }
export type ViewEffect = { kind: 'change'; name: string; value: ViewValue } | { kind: 'copy'; text: string }
type TextReader = (values: ViewValues) => ViewScalar
type ViewText = { id: string } & (
  | { kind: 'Text' | 'Quote' | 'Badge' | 'Callout'; read: TextReader }
  | { kind: 'Title'; label: string; read?: TextReader }
)
type Reader<T> = (values: ViewValues) => T | null
export type ViewNode = ViewField | ViewText | ({ id: string } & (
  | { kind: 'Divider' }
  | { kind: 'Markdown' | 'Code'; text: string }
  | { kind: 'Col' | 'Row' | 'Card' | 'Tabs'; children: Array<ViewNode> }
  | { kind: 'Grid'; columns: number; children: Array<ViewNode> }
  | { kind: 'List'; type: 'plain' | 'steps' | 'timeline'; children: Array<ViewNode> }
  | { kind: 'TabItem' | 'ListItem' | 'Accordion'; label: string; children: Array<ViewNode> }
  | { kind: 'Button' | 'IconButton' | 'Pressable'; label: string; act: Reader<ViewEffect>; resolve?: Reader<ViewEffect | 'empty'> }
  | { kind: 'Table'; headers: Array<string>; numeric: Array<boolean>; read: Reader<ViewRows> }
  | { kind: 'Chart'; type: 'bar' | 'line' | 'area' | 'pie' | 'donut'; label: string; read: Reader<ViewRows> }
  | { kind: 'Svg'; label: string; width: number; height: number; read: Reader<Array<ViewShape>> }
))

function reader<T>(evaluate: (ctx: Frame) => T): Reader<T> {
  return values => {
    try {return evaluate(new Frame(values))} catch {return null}
  }
}

function display<T>(evaluate: (ctx: Frame) => T) {
  const read = reader(evaluate)
  check(read(new Map()) !== null)
  return read
}

export function viewText(node: ViewText, values: ViewValues, fallback = '—'): string {
  if (!node.read) {return node.kind === 'Title' ? node.label : fallback}
  try {return String(node.read(values))} catch {return fallback}
}

function visible(value: ViewScalar) {
  const text = String(value)
  check(validBlock(text))
  return text
}

function effect(line: Line): Reader<ViewEffect | 'empty'> {
  const action = line.next()
  line.need('(')
  if (action === '@CopyToClipboard') {
    const expr = line.expression()
    line.need(')')
    return reader<ViewEffect | 'empty'>(ctx => {
      const value = expr.read(ctx)
      if (typeof value === 'string' && !value.trim()) {return 'empty'}
      return { kind: 'copy', text: visible(value) }
    })
  }
  const field = line.field()
  const name = field.name
  if (action === '@Reset') {
    line.need(')')
    return reader(() => ({ kind: 'change', name, value: field.initial }))
  }
  if (action === '@Toggle') {
    check(field.kind === 'Checkbox')
    line.need(')')
    return reader(ctx => ({ kind: 'change', name, value: !ctx.value(field) }))
  }
  check(action === '@Set')
  line.need(',')
  const expr = line.expression()
  check(expr.type === typeof field.initial)
  line.need(')')
  return reader(ctx => {
    const value = expr.read(ctx)
    check(validViewValue(field, value))
    return { kind: 'change', name, value }
  })
}

function shape(line: Line): (ctx: Frame) => ViewShape {
  const kind = line.next()
  line.need('(')
  const coordinate = (first = false, size = false) => {
    if (!first) {line.need(',')}
    const expr = line.expression()
    check(expr.type === 'number')
    return (ctx: Frame) => {
      const value = number(expr.read(ctx))
      check(Math.abs(value) <= 8192 && (!size || value >= 0))
      return value
    }
  }
  const x = coordinate(true)
  const y = coordinate()
  if (kind === 'SvgText') {
    line.need(',')
    const expr = line.expression()
    line.need(')')
    return ctx => ({ kind, x: x(ctx), y: y(ctx), text: visible(expr.read(ctx)) })
  }
  const w = coordinate(false, kind !== 'Line')
  if (kind === 'Circle') {
    line.need(')')
    return ctx => ({ kind, cx: x(ctx), cy: y(ctx), r: w(ctx) })
  }
  check(kind === 'Line' || kind === 'Rect')
  const h = coordinate(false, kind === 'Rect')
  line.need(')')
  return kind === 'Rect'
    ? ctx => ({ kind, x: x(ctx), y: y(ctx), w: w(ctx), h: h(ctx) })
    : ctx => ({ kind, x1: x(ctx), y1: y(ctx), x2: w(ctx), y2: h(ctx) })
}

// Charge maximum output before any filtering, including repeated references to the same Data.
function displayRows(line: Line) {
  const rows = line.rows()
  line.env.remainingCells -= rows.maxRows * rows.columns.length
  check(line.env.remainingCells >= 0)
  return rows
}

function readable(rows: ViewRows) {
  let size = 0
  for (const row of rows) {
    for (const item of row) {
      if (typeof item !== 'string' || !item) {continue}
      size += item.length
      check(size <= 16_384 && validBlock(item))
    }
  }
  return rows
}

function titleSize(line: Line) {
  if (line.take(',')) {check(/^(?:sm|md|lg|xl|2xl|3xl)$/.test(line.label()))}
}

export function output(id: string, kind: string, line: Line): ViewNode {
  const rich = line.env.rich
  if (kind === 'Title' && !rich) {
    const label = line.label()
    titleSize(line)
    return { id, kind, label }
  }
  if (kind === 'Title' || kind === 'Text' || kind === 'Quote' || kind === 'Badge' || kind === 'Callout') {
    const expr = line.expression()
    const read = (values: ViewValues) => {
      const value = expr.read(new Frame(values))
      if (rich) {visible(value)}
      if (kind === 'Title') {check(validText(String(value)))}
      return value
    }
    const initial = String(read(new Map()))
    check(initial.trim())
    if (kind === 'Title') {
      titleSize(line)
      return { id, kind, label: initial, read }
    }
    return { id, kind, read }
  }
  if (kind === 'Markdown' || kind === 'Code') {return { id, kind, text: line.block() }}
  if (kind === 'Divider') {return { id, kind }}
  if (kind === 'Button' || kind === 'IconButton' || kind === 'Pressable') {
    const label = line.label()
    line.need(',')
    const resolve = effect(line)
    return { id, kind, label, resolve, act: values => {
      const result = resolve(values)
      return result === 'empty' ? null : result
    } }
  }
  if (kind === 'Svg') {
    const label = line.label()
    line.need(',')
    const width = line.numeric()
    line.need(',')
    const height = line.numeric()
    check(width >= 1 && width <= 4096 && height >= 1 && height <= 4096 && Math.max(width, height) <= 16 * Math.min(width, height))
    line.need(',')
    const shapes = line.list(() => shape(line))
    line.env.remainingCells -= shapes.length
    check(shapes.length <= 64 && line.env.remainingCells >= 0)
    return { id, kind, label, width, height, read: display(ctx => shapes.map(item => item(ctx))) }
  }
  if (kind === 'Table') {
    const headers = line.list(() => line.label())
    line.need(',')
    const rows = displayRows(line)
    check(headers.length === rows.columns.length)
    return { id, kind, headers, numeric: rows.columns.map(type => type === 'number'), read: display(ctx => readable(rows.read(ctx))) }
  }
  check(kind === 'Chart')
  const type = line.label()
  check(type === 'bar' || type === 'line' || type === 'area' || type === 'pie' || type === 'donut')
  line.need(',')
  const label = line.label()
  line.need(',')
  const rows = displayRows(line)
  check(rows.columns.length === 2 && rows.columns[1] === 'number')
  return { id, kind, label, type, read: display(ctx => {
    const data = readable(rows.read(ctx))
    if (type === 'pie' || type === 'donut') {check(data.every(row => number(row[1]) >= 0))}
    return data
  }) }
}
