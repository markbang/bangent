import { check, collectionLimit, number, validBlock, validText, validViewValue } from './view-values'
import type { ViewField, ViewScalar, ViewValue, ViewValues } from './view-values'

export type ViewRows = Array<Array<ViewScalar>>
type Type = 'string' | 'number' | 'boolean'
type Expr = { type: Type; read: (ctx: Frame) => ViewScalar }
type Rows = { columns: Array<Type>; maxRows: number; read: (ctx: Frame) => ViewRows }
export type Environment = {
  rich: boolean
  remainingCells: number
  fields: Map<string, ViewField>
  data: Map<string, Rows>
  used: Set<string>
}

/** One budget and one named-data cache per read, never shared between edits. */
export class Frame {
  readonly values: ViewValues
  readonly cache = new Map<Rows, ViewRows>()
  readonly #validated = new Map<ViewField, ViewValue>()
  row?: Array<ViewScalar>
  #remaining = 8192
  constructor(values: ViewValues) {this.values = values}

  spend(amount = 1) {
    this.#remaining -= amount
    check(this.#remaining >= 0)
  }

  value(field: ViewField) {
    const cached = this.#validated.get(field)
    if (cached !== undefined) {return cached}
    const value = this.values.has(field.name) ? this.values.get(field.name) : field.initial
    check(value !== undefined && value !== null && validViewValue(field, value))
    this.#validated.set(field, value)
    return value
  }
}

const emptyAggregate = new Error('Empty aggregate')

function typeOf(value: ViewScalar): Type {
  return typeof value === 'string' ? 'string' : typeof value === 'number' ? 'number' : 'boolean'
}

function bounded(text: string) {
  check(text.length <= 2048)
  return text
}

const precedence = new Map([['==', 1], ['!=', 1], ['>', 1], ['<', 1], ['>=', 1], ['<=', 1], ['+', 2], ['-', 2], ['*', 3], ['/', 3]])

function combine(left: Expr, op: string, right: Expr, rich: boolean): Expr {
  if (op === '==' || op === '!=') {
    check(left.type === right.type)
    return { type: 'boolean', read: ctx => (left.read(ctx) === right.read(ctx)) === (op === '==') }
  }
  if (op === '+' && (left.type === 'string' || right.type === 'string')) {
    return { type: 'string', read: ctx => {
      const value = String(left.read(ctx)) + String(right.read(ctx))
      return rich ? bounded(value) : value
    } }
  }
  check(left.type === 'number' && right.type === 'number')
  if (op === '<' || op === '>' || op === '<=' || op === '>=') {
    check(rich)
    return { type: 'boolean', read: ctx => {
      const a = number(left.read(ctx))
      const b = number(right.read(ctx))
      return op === '<' ? a < b : op === '>' ? a > b : op === '<=' ? a <= b : a >= b
    } }
  }
  return { type: 'number', read: ctx => {
    const a = number(left.read(ctx))
    const b = number(right.read(ctx))
    return number(op === '+' ? a + b : op === '-' ? a - b : op === '*' ? a * b : a / b)
  } }
}

export function nameOf(token: string) {
  check(/^[a-z]\w{0,31}$/.test(token) && !['true', 'false', 'null', 'constructor'].includes(token))
  return token
}

export function fieldName(token: string) {
  check(token.startsWith('$'))
  return nameOf(token.slice(1))
}

export class Line {
  readonly env: Environment
  readonly #tokens: Array<string> = []
  #index = 0
  #scope?: Array<Type>

  constructor(source: string, env: Environment) {
    this.env = env
    const token = / *("(?:[^"\\]|\\["\\n])*"|[$@]?[a-zA-Z]\w*|\d+(?:\.\d+)?|==|!=|>=|<=|[<>()[\],+*/?:-])/gy
    while (token.lastIndex < source.length) {
      const match = token.exec(source)
      check(match && this.#tokens.length < (env.rich ? 1024 : 80))
      this.#tokens.push(match[1])
    }
  }

  next() {
    check(this.#index < this.#tokens.length)
    return this.#tokens[this.#index++]
  }

  take(expected: string) {
    if (this.#tokens[this.#index] !== expected) {return false}
    this.#index++
    return true
  }

  need(expected: string) {check(this.take(expected))}
  end() {check(this.#index === this.#tokens.length)}

  field() {
    const field = this.env.fields.get(fieldName(this.next()))
    check(field)
    return field
  }

  #literal(token: string, expression = false): ViewScalar {
    if (token === 'true' || token === 'false') {return token === 'true'}
    if (token.startsWith('"')) {
      const text = token.slice(1, -1).replaceAll(/\\(["\\n])/g, (_, escape: string) => escape === 'n' ? '\n' : escape)
      if (this.env.rich) {check(text === '' || (expression && /^[ \n]{1,2048}$/.test(text)) || validBlock(text))}
      else {check((expression && /^ {1,160}$/.test(text)) || validText(text))}
      return text
    }
    check(/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(token))
    return number(Number(token))
  }

  initial(): ViewValue {
    if (this.take('[')) {this.need(']'); return []}
    return this.#literal((this.take('-') ? '-' : '') + this.next())
  }

  numeric() {return number(this.initial())}

  label(limit = 160) {
    const value = this.#literal(this.next())
    check(validText(value, limit))
    return value
  }

  block() {
    const value = this.#literal(this.next())
    check(typeof value === 'string' && validBlock(value))
    return value
  }

  list<T>(item: () => T) {
    this.need('[')
    const items = [item()]
    while (this.take(',')) {items.push(item())}
    this.need(']')
    return items
  }

  expression(minimum = 0, depth = 0): Expr {
    check(depth < (this.env.rich ? 16 : 12))
    const atom = this.#atom(depth)
    let result: Expr = { type: atom.type, read: ctx => {ctx.spend(); return atom.read(ctx)} }
    for (;;) {
      const op = this.#tokens[this.#index]
      const priority = precedence.get(op)
      if (!priority || priority < minimum) {break}
      this.next()
      result = combine(result, op, this.expression(priority + 1, depth + 1), this.env.rich)
    }
    if (minimum || !this.take('?')) {return result}
    check(result.type === 'boolean')
    const yes = this.expression(0, depth + 1)
    this.need(':')
    const no = this.expression(0, depth + 1)
    check(yes.type === no.type)
    return { type: yes.type, read: ctx => result.read(ctx) ? yes.read(ctx) : no.read(ctx) }
  }

  #atom(depth: number): Expr {
    const token = this.next()
    if (token === '(' || token.startsWith('@')) {
      if (token !== '(') {this.need('(')}
      const arg = token === '(' ? this.expression(0, depth + 1) : this.#call(token, depth + 1)
      this.need(')')
      return arg
    }
    if (token.startsWith('$')) {
      const field = this.env.fields.get(fieldName(token))
      check(field && !Array.isArray(field.initial))
      return { type: typeOf(field.initial), read: ctx => {
        const value = ctx.value(field)
        check(!Array.isArray(value))
        return value
      } }
    }
    const value = this.#literal(token === '-' ? '-' + this.next() : token, true)
    return { type: typeOf(value), read: () => value }
  }

  #column(columns: Array<Type>) {
    const index = this.numeric() - 1
    check(Number.isInteger(index) && index >= 0 && index < columns.length)
    return index
  }

  #call(fn: string, depth: number): Expr {
    check(this.env.rich || fn === '@Round')
    if (fn === '@Cell') {
      check(this.#scope)
      const index = this.#column(this.#scope)
      return { type: this.#scope[index], read: ctx => {check(ctx.row); return ctx.row[index]} }
    }
    if (['@Count', '@Sum', '@Avg', '@Min', '@Max', '@Join'].includes(fn)) {return this.#aggregate(fn, depth)}
    const first = this.#tokens[this.#index]
    if (fn === '@Includes' && (first === '[' || this.env.data.has(first) ||
      ['@Each', '@Filter', '@GroupBy', '@Sort'].includes(first) || (first.startsWith('$') && this.env.fields.get(first.slice(1))?.kind === 'Collection'))) {
      const rows = this.rows(depth)
      this.need(',')
      const index = this.#column(rows.columns)
      this.need(',')
      const item = this.expression(0, depth)
      check(item.type === rows.columns[index])
      return { type: 'boolean', read: ctx => {
        const value = item.read(ctx)
        return rows.read(ctx).some(row => row[index] === value)
      } }
    }
    const a = this.expression(0, depth)
    const next = () => {this.need(','); return this.expression(0, depth)}
    if (fn === '@Default') {
      const b = next()
      check(a.type === b.type)
      return { type: a.type, read: ctx => {
        try {
          const value = a.read(ctx)
          if (value !== '') {return value}
        } catch (error) {if (error !== emptyAggregate) {throw error}}
        return b.read(ctx)
      } }
    }
    if (fn === '@Toggle') {
      check(a.type === 'boolean')
      return { type: 'boolean', read: ctx => !a.read(ctx) }
    }
    if (fn === '@Includes') {
      const b = next()
      check(a.type === 'string' && b.type === 'string')
      return { type: 'boolean', read: ctx => String(a.read(ctx)).includes(String(b.read(ctx))) }
    }
    check(a.type === 'number')
    if (fn === '@Plural') {
      const one = next()
      const many = next()
      check(one.type === 'string' && many.type === 'string')
      return { type: 'string', read: ctx => (a.read(ctx) === 1 ? one : many).read(ctx) }
    }
    if (fn === '@Clamp') {
      const min = next()
      const max = next()
      check(min.type === 'number' && max.type === 'number')
      return { type: 'number', read: ctx => {
        const lo = number(min.read(ctx))
        const hi = number(max.read(ctx))
        check(lo <= hi)
        return Math.max(lo, Math.min(hi, number(a.read(ctx))))
      } }
    }
    check(fn === '@Round' || fn === '@Format' || fn === '@Percent')
    const total = fn === '@Percent' ? next() : undefined
    check(!total || total.type === 'number')
    const digits = this.take(',') ? this.next() : '0'
    check(/^[0-4]$/.test(digits))
    const scale = 10 ** Number(digits)
    if (fn === '@Round') {return { type: 'number', read: ctx => number(Math.round(number(a.read(ctx)) * scale) / scale) }}
    return { type: 'string', read: ctx => {
      const n = number(a.read(ctx))
      return total ? number(100 * n / number(total.read(ctx))).toFixed(Number(digits)) + '%' : n.toFixed(Number(digits))
    } }
  }

  #aggregate(fn: string, depth: number): Expr {
    const rows = this.rows(depth)
    if (fn === '@Count') {return { type: 'number', read: ctx => rows.read(ctx).length }}
    this.need(',')
    const index = this.#column(rows.columns)
    if (fn === '@Join') {
      this.need(',')
      const separator = this.expression(0, depth)
      check(separator.type === 'string')
      return { type: 'string', read: ctx => bounded(rows.read(ctx).map(row => row[index]).join(String(separator.read(ctx)))) }
    }
    check(rows.columns[index] === 'number')
    return { type: 'number', read: ctx => {
      const values = rows.read(ctx).map(row => number(row[index]))
      if (!values.length && fn !== '@Sum') {throw emptyAggregate}
      if (fn === '@Min') {return Math.min(...values)}
      if (fn === '@Max') {return Math.max(...values)}
      const sum = values.reduce((a, b) => a + b, 0)
      return number(fn === '@Sum' ? sum : sum / values.length)
    } }
  }

  rows(depth = 0): Rows {
    check(depth < 16)
    const source = this.#rows(depth + 1)
    return { columns: source.columns, maxRows: source.maxRows, read: ctx => {
      const rows = source.read(ctx)
      ctx.spend(rows.length * source.columns.length)
      return rows
    } }
  }

  #rows(depth: number): Rows {
    const token = this.#tokens[this.#index]
    if (token === '[') {
      const cells = this.list(() => this.list(() => this.expression(0, depth)))
      const columns = cells[0].map(cell => cell.type)
      check(cells.length <= 64 && columns.length <= 12 && cells.every(row => row.length === columns.length && row.every((cell, i) => cell.type === columns[i])))
      return { columns, maxRows: cells.length, read: ctx => cells.map(row => row.map(cell => cell.read(ctx))) }
    }
    if (token.startsWith('$')) {
      const field = this.field()
      check(field.kind === 'Collection')
      return { columns: ['string', 'boolean'], maxRows: collectionLimit, read: ctx => {
        const value = ctx.value(field)
        check(Array.isArray(value))
        return value.map(item => [item.text, item.checked])
      } }
    }
    if (!token.startsWith('@')) {
      const source = this.env.data.get(this.next())
      check(source)
      this.env.used.add(token)
      return { columns: source.columns, maxRows: source.maxRows, read: ctx => {
        const rows = ctx.cache.get(source) ?? source.read(ctx)
        ctx.cache.set(source, rows)
        return rows
      } }
    }
    this.next()
    this.need('(')
    const rows = this.rows(depth)
    this.need(',')
    if (token === '@Each' || token === '@Filter') {
      const scope = this.#scope
      this.#scope = rows.columns
      const cells = token === '@Each' ? this.list(() => this.expression(0, depth)) : [this.expression(0, depth)]
      this.#scope = scope
      this.need(')')
      check(cells.length <= 12 && (token === '@Each' || cells[0].type === 'boolean'))
      return { columns: token === '@Each' ? cells.map(cell => cell.type) : rows.columns, maxRows: rows.maxRows, read: ctx => {
        const input = rows.read(ctx)
        const result: ViewRows = []
        const before = ctx.row
        try {
          for (const row of input) {
            ctx.row = row
            if (token === '@Each') {result.push(cells.map(cell => cell.read(ctx)))}
            else if (cells[0].read(ctx)) {result.push(row)}
          }
        } finally {ctx.row = before}
        return result
      } }
    }
    const index = this.#column(rows.columns)
    if (token === '@GroupBy') {
      this.need(')')
      return { columns: [rows.columns[index], 'number'], maxRows: rows.maxRows, read: ctx => {
        const counts = new Map<ViewScalar, number>()
        for (const row of rows.read(ctx)) {counts.set(row[index], (counts.get(row[index]) ?? 0) + 1)}
        return Array.from(counts)
      } }
    }
    check(token === '@Sort')
    this.need(',')
    const order = this.label()
    check(order === 'asc' || order === 'desc')
    this.need(')')
    return { columns: rows.columns, maxRows: rows.maxRows, read: ctx => [...rows.read(ctx)].sort((a, b) =>
      (a[index] === b[index] ? 0 : a[index] < b[index] ? -1 : 1) * (order === 'asc' ? 1 : -1)) }
  }
}
