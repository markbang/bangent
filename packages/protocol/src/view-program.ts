export type CollectionItem = { text: string; checked: boolean }
export const collectionLimit = 24
type Scalar = string | number | boolean
export type ViewValue = Scalar | Array<CollectionItem>
export type ViewField = { id: string; name: string; label: string } & (
  | { kind: 'Input'; type: 'text'; initial: string }
  | { kind: 'Input'; type: 'number'; initial: number }
  | { kind: 'Checkbox'; initial: boolean; lineThrough: boolean }
  | { kind: 'RadioGroup'; initial: string; options: Array<string> }
  | { kind: 'Collection'; initial: Array<CollectionItem> }
)
type Values = ReadonlyMap<string, ViewValue | null>
type ViewText = { id: string; kind: 'Text'; read: (values: Values) => Scalar }
export type ViewNode = ViewField | { id: string; kind: 'Title'; label: string } | ViewText | { id: string; kind: 'Col' | 'Row'; children: Array<ViewNode> }
export type ViewProgram = { root: ViewNode; fields: Array<ViewField> }

const components = {
  Col: '[childNames]', Row: '[childNames]', Title: '"heading"', Text: 'expression',
  Input: '$field, "label", "text" or "number"', Checkbox: '$field, "label"[, true to strike through]',
  RadioGroup: '$field, ["option A", "option B", ...], "label"', Collection: '$field, "label"',
} satisfies Record<ViewNode['kind'], string>
const limit = 1_000_000_000
const maxNodes = 24
const maxText = 160
const maxLine = 512
const maxLength = 8192
const maxLayout = 4
const maxOptions = 5
const optionLength = 32

export const viewLanguage = `OpenUI Lang 1.0 subset. One assignment per line. First root = Col([names]), then $field = literal defaults (string, number, boolean, or [] only for Collection), then name = Component(...) definitions. Names start with a lowercase ASCII letter; use only letters, digits and underscores. Use each node once and bind each field to one control. Group related items with nested Col and short side-by-side items with Row. Only these components:
${Object.entries(components).map(([kind, args]) => `${kind}(${args})`).join('\n')}
Collection: at most one per view, initially empty, for up to ${collectionLimit} editable lines with independent checkboxes. Never use it in expressions. RadioGroup: 2–${maxOptions} distinct options of at most ${optionLength} characters, default is one of them. Text expressions: literals, $fields, parentheses, numeric + - * /, string concatenation with +, == !=, condition ? yes : no, @Round(number[, digits 0–4]). Keep both alternatives the same type. No URLs, markup or actions. Use short nonempty double-quoted strings (≤${maxText} characters), numbers within ±${limit}, ≤${maxLayout} layout levels, ≤${maxNodes} nodes besides root, ≤${maxLine} characters per line, ≤${maxLength} total.`

function check<T>(condition: T): asserts condition {
  if (!condition) {throw new Error('Invalid answer view')}
}

function validText<T>(value: T): value is T & string {
  return typeof value === 'string' && value.length <= maxText && !!value.trim() &&
    !/[<>⟪⟫\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]|\/\/|\b(?:javascript|data|mailto):|[a-z][\w+.-]*:\//iu.test(value)
}

function validNumber<T>(value: T): value is T & number {
  return typeof value === 'number' && Math.abs(value) <= limit
}

export function validCollection(value: unknown): value is Array<CollectionItem> {
  if (!Array.isArray(value) || value.length > collectionLimit) {return false}
  for (const item of value as Array<unknown>) {
    if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).length !== 2 ||
      !('text' in item) || !validText(item.text) || item.text !== item.text.trim() || !('checked' in item) || typeof item.checked !== 'boolean') {return false}
  }
  return true
}

export function sameViewValue(a: ViewValue, b: ViewValue): boolean {
  return a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length &&
    a.every(({ text, checked }, i) => text === b[i].text && checked === b[i].checked))
}

export function validViewValue(field: ViewField, value: unknown): boolean {
  switch (field.kind) {
    case 'Collection': return validCollection(value)
    case 'RadioGroup': return typeof value === 'string' && field.options.includes(value)
    case 'Checkbox': return typeof value === 'boolean'
    case 'Input': return field.type === 'number' ? validNumber(value) : validText(value)
  }
}

export function viewText(node: ViewText, values: Values): string {
  try {return String(node.read(values))} catch {return '—'}
}

function number(value: ViewValue) {
  check(validNumber(value))
  return value
}

type Expression = { type: 'string' | 'number' | 'boolean'; read: ViewText['read'] }
const precedence = new Map([['==', 1], ['!=', 1], ['+', 2], ['-', 2], ['*', 3], ['/', 3]])

function combine(left: Expression, op: string, right: Expression): Expression {
  if (op === '==' || op === '!=') {
    check(left.type === right.type)
    return { type: 'boolean', read: values => (left.read(values) === right.read(values)) === (op === '==') }
  }
  if (op === '+' && (left.type === 'string' || right.type === 'string')) {
    return { type: 'string', read: values => String(left.read(values)) + String(right.read(values)) }
  }
  check(left.type === 'number' && right.type === 'number')
  return { type: 'number', read: values => {
    const a = number(left.read(values))
    const b = number(right.read(values))
    return number(op === '+' ? a + b : op === '-' ? a - b : op === '*' ? a * b : a / b)
  } }
}

const identifier = /^[a-z]\w{0,31}$/
function nameOf(token: string) {
  check(identifier.test(token) && !['true', 'false', 'null', 'constructor'].includes(token))
  return token
}

function fieldName(token: string) {
  check(token.startsWith('$'))
  return nameOf(token.slice(1))
}

function literal(token: string): Scalar {
  if (token === 'true' || token === 'false') {return token === 'true'}
  if (token.startsWith('"')) {
    const text = token.slice(1, -1).replaceAll(/\\(["\\])/g, '$1')
    check(validText(text))
    return text
  }
  check(/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(token))
  return number(Number(token))
}

/** Only complete statements. Compile a small typed tree of pure reads; never resolve expressions by node name. */
class Line {
  readonly tokens: Array<string> = []
  #index = 0

  constructor(source: string) {
    const token = / *("(?:[^"\\]|\\["\\])*"|\$?[a-zA-Z]\w*|\d+(?:\.\d+)?|@Round|==|!=|[()[\],+*/?:-])/gy
    while (token.lastIndex < source.length) {
      const match = token.exec(source)
      check(match && this.tokens.length < 80)
      this.tokens.push(match[1])
    }
  }

  next() {
    check(this.#index < this.tokens.length)
    return this.tokens[this.#index++]
  }

  take(expected: string) {
    if (this.tokens[this.#index] !== expected) {return false}
    this.#index++
    return true
  }

  need(expected: string) {check(this.take(expected))}
  end() {check(this.#index === this.tokens.length)}

  label() {
    const value = literal(this.next())
    check(typeof value === 'string')
    return value
  }

  list<T>(item: () => T) {
    this.need('[')
    const items = [item()]
    while (this.take(',')) {items.push(item())}
    this.need(']')
    return items
  }

  expression(fields: Map<string, ViewField>, minimum = 0, depth = 0): Expression {
    check(depth < 12)
    let result = this.#atom(fields, depth)
    for (;;) {
      const op = this.tokens[this.#index]
      const priority = precedence.get(op)
      if (!priority || priority < minimum) {break}
      this.next()
      result = combine(result, op, this.expression(fields, priority + 1, depth + 1))
    }
    if (minimum || !this.take('?')) {return result}
    check(result.type === 'boolean')
    const yes = this.expression(fields, 0, depth + 1)
    this.need(':')
    const no = this.expression(fields, 0, depth + 1)
    check(yes.type === no.type)
    return { type: yes.type, read: values => result.read(values) ? yes.read(values) : no.read(values) }
  }

  #atom(fields: Map<string, ViewField>, depth: number): Expression {
    const token = this.next()
    if (token === '(' || token === '@Round') {
      if (token === '@Round') {this.need('(')}
      const arg = this.expression(fields, 0, depth + 1)
      if (token === '(') {this.need(')'); return arg}
      check(arg.type === 'number')
      const digits = this.take(',') ? this.next() : '0'
      check(/^[0-4]$/.test(digits))
      this.need(')')
      const scale = 10 ** Number(digits)
      return { type: 'number', read: values => Math.round(number(arg.read(values)) * scale) / scale }
    }
    if (token.startsWith('$')) {
      const name = fieldName(token)
      const field = fields.get(name)
      check(field && field.kind !== 'Collection')
      return { type: typeof field.initial === 'string' ? 'string' : typeof field.initial === 'number' ? 'number' : 'boolean', read: values => {
        const value = values.has(name) ? values.get(name) : field.initial
        check(value !== undefined && value !== null && !Array.isArray(value) && validViewValue(field, value))
        return value
      } }
    }
    const value = /^" +"$/.test(token) && token.length <= maxText + 2 ? token.slice(1, -1) : literal(token === '-' ? '-' + this.next() : token)
    return { type: typeof value === 'string' ? 'string' : typeof value === 'number' ? 'number' : 'boolean', read: () => value }
  }
}

function control(id: string, kind: string, line: Line, defaults: Map<string, ViewValue>): ViewField {
  const name = fieldName(line.next())
  const initial = defaults.get(name)
  check(defaults.delete(name))
  line.need(',')
  if (kind === 'RadioGroup') {
    const options = line.list(() => line.label())
    line.need(',')
    const label = line.label()
    check(options.length >= 2 && options.length <= maxOptions && new Set(options).size === options.length && options.every(option => option.length <= optionLength))
    check(typeof initial === 'string' && options.includes(initial))
    if (line.take(',')) {line.need('"pills"')}
    return { id, name, kind, label, initial, options }
  }
  const label = line.label()
  if (kind === 'Collection') {
    check(Array.isArray(initial))
    return { id, name, kind, label, initial }
  }
  if (kind === 'Input') {
    line.need(',')
    const type = line.label()
    if (type === 'number' && typeof initial === 'number') {return { id, name, kind, label, type, initial }}
    check(type === 'text' && typeof initial === 'string')
    return { id, name, kind, label, type, initial }
  }
  check(kind === 'Checkbox' && typeof initial === 'boolean')
  const lineThrough = line.take(',') ? literal(line.next()) : false
  check(typeof lineThrough === 'boolean')
  return { id, name, kind, label, initial, lineThrough }
}

export function parseViewProgram(program: string): ViewProgram | null {
  try {
    check(typeof program === 'string' && program.length <= maxLength)
    const lines = program.split('\n')
    check(lines.length <= 2 * maxNodes + 1)
    const defaults = new Map<string, ViewValue>()
    const bindings = new Map<string, ViewField>()
    const nodes = new Map<string, (depth: number) => ViewNode>()
    const fields: Array<ViewField> = []
    function build(id: string, depth: number): ViewNode {
      const factory = nodes.get(id)
      check(factory && nodes.delete(id))
      const node = factory(depth)
      if ('name' in node) {fields.push(node)}
      return node
    }
    for (const source of lines) {
      check(source.length <= maxLine && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(source))
      const match = /^(\$?[a-z]\w{0,31}) *= *(.+)$/.exec(source.trim())
      check(match)
      const [, id, rhs] = match
      if (id.startsWith('$')) {
        const name = fieldName(id)
        check(nodes.size === 1 && !defaults.has(name))
        const line = new Line(rhs)
        if (line.take('[')) {
          line.need(']')
          defaults.set(name, [])
        } else {defaults.set(name, literal((line.take('-') ? '-' : '') + line.next()))}
        line.end()
        continue
      }
      nameOf(id)
      check(!nodes.has(id) && nodes.size <= maxNodes && (nodes.size || id === 'root'))
      const line = new Line(rhs)
      const kind = line.next()
      check(Object.hasOwn(components, kind) && (id !== 'root' || kind === 'Col'))
      line.need('(')
      if (kind === 'Col' || kind === 'Row') {
        const children = line.list(() => nameOf(line.next()))
        line.need(')')
        line.end()
        nodes.set(id, depth => {
          check(depth < maxLayout)
          return { id, kind, children: children.map(child => build(child, depth + 1)) }
        })
      } else if (kind === 'Text') {
        nodes.set(id, () => {
          const expression = line.expression(bindings)
          line.need(')')
          line.end()
          check(String(expression.read(new Map())).trim())
          return { id, kind, read: expression.read }
        })
      } else {
        if (kind === 'Title') {
          const label = line.label()
          if (line.take(',')) {check(/^(?:sm|md|lg|xl|2xl|3xl)$/.test(line.label()))}
          nodes.set(id, () => ({ id, kind, label }))
        } else {
          const field = control(id, kind, line, defaults)
          bindings.set(field.name, field)
          nodes.set(id, () => field)
        }
        line.need(')')
        line.end()
      }
    }
    const root = build('root', 0)
    check(!nodes.size && !defaults.size && fields.length)
    const collections = fields.filter(field => field.kind === 'Collection')
    if (collections.length) {
      check(collections.length === 1 && new Set(fields.map(field => field.label.trim())).size === fields.length)
    }
    return { root, fields }
  } catch {return null}
}
