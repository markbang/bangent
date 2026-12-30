import { fieldName, Line, nameOf } from './view-expressions'
import type { Environment } from './view-expressions'
import { output } from './view-nodes'
import type { ViewNode } from './view-nodes'
import { check, collectionLimit, validViewValue } from './view-values'
import type { ViewField, ViewValue } from './view-values'

export { collectionLimit, sameViewValue, validCollection, validViewValue } from './view-values'
export type { CollectionItem, ViewField, ViewScalar, ViewValue, ViewValues } from './view-values'
export type { ViewRows } from './view-expressions'
export { viewText } from './view-nodes'
export type { ViewEffect, ViewNode, ViewShape } from './view-nodes'

export type ViewCapability = 'scalar' | 'collections' | 'rich'
export type ViewProgram = { root: ViewNode; fields: Array<ViewField>; capability: ViewCapability }

const basic = {
  Col: '[children]', Row: '[children]', Title: 'expr', Text: 'expr',
  Input: '$field, "label", "text" or "number"', Checkbox: '$field, "label"[, true to strike through]',
  RadioGroup: '$field, ["A", "B"], "label"', Collection: '$field, "label"',
}
const components = {
  ...basic,
  Card: '[children]', Grid: '[children], columns 1–4', Tabs: '[TabItem names]', TabItem: '"label", [children]',
  Accordion: '"label", [children]', Divider: '', Badge: 'expr', Callout: 'expr', Quote: 'expr',
  List: '"plain" or "steps" or "timeline", [ListItem names]', ListItem: '"label", [children]',
  Markdown: '"text"', Code: '"text"', Table: '["header", ...], rows',
  Chart: '"bar" or "line" or "area" or "pie" or "donut", "label", rows of [category, number]',
  Svg: '"description", width, height, [Rect(x,y,w,h), Circle(cx,cy,r), Line(x1,y1,x2,y2), SvgText(x,y,expr)]',
  TextArea: '$field, "label"', DatePicker: '$field, "label"', Slider: '$field, "label", min, max, step[, "unit"]',
  SegmentedControl: '$field, ["A", "B"], "label"', Select: '$field, ["A", "B"], "label"',
  Button: '"label", action', IconButton: '"label", action', Pressable: '"label", action',
} satisfies Record<ViewNode['kind'], string>

function signatures(definitions: Record<string, string>) {
  return Object.entries(definitions).map(([kind, args]) => `${kind}(${args})`).join('\n')
}

const round = '@Round(n[,digits])'
export const viewBasics = `${signatures(basic)}\nNumeric rounding: ${round}`

export const viewLanguage = `OpenUI Lang (local). One assignment per line; no blank lines or comments. Order: root = Col([names]), then $field = literal defaults, optional name = Data(rows), then name = Component(...). No other assignments. Reuse Data; no unused definitions. Use each node once; children are bare names, not calls. Names: [a-z][A-Za-z0-9_]{0,31}. Bind each $field to one control with a unique label. Example:
root = Col([gain, peak, plot, sheet])
$gain = 2
samples = Data([["Left", 7 * $gain], ["Right", 9 * $gain]])
gain = Slider($gain, "Gain", 1, 5, 1, "×")
peak = Title("Peak: " + @Format(@Max(samples, 2), 1))
plot = Chart("bar", "Signal", samples)
sheet = Table(["Channel", "Signal"], samples)
Only these components:
${signatures(components)}
Use Title for a short heading (one line, ≤160 characters), Text for a subtitle, Badge for a status. Each accepts a literal or a calculated expr. Keep labels, options and headers literal.
At least one control. Defaults: double-quoted text ("" for blank), number, true/false, "YYYY-MM-DD", exact choice (2–5 options; Select up to 32), [] for one Collection of up to ${collectionLimit} checkable lines. Slider default and max must land on steps from min. Actions only @Set($field, expr), @Toggle($checkbox), @Reset($field), @CopyToClipboard(expr); never send.
Scalar expr: literals, $fields, parentheses, + - * /, + joins text, == != < <= > >=, condition ? yes : no (same type). Numbers: ${round}, @Clamp(n,min,max). Text: @Format(n[,digits]), @Percent(part,total[,digits]), @Plural(n,"one","many"). Use literal digits 0–4. Boolean: @Includes(text,part), @Includes(rows,col,value), @Toggle(bool).
Rows: rectangular [[expr,...],...] with consistent column types, earlier Data name, $collection as [text,checked] rows, @Filter(rows,condition), @Each(rows,[expr,...]), @Sort(rows,col,"asc" or "desc"), @GroupBy(rows,col) → [key,count] rows. Columns start at 1; @Cell(col) only inside Filter/Each. Chart: exactly [category,number], no formatted values. Aggregates: @Count(rows), @Sum/@Avg/@Min/@Max(rows,col), @Join(rows,col,"separator"). Empty Sum/Count = 0. Guard empty text or aggregates with @Default(expr,sameTypeFallback); guard zero divisors with a condition.
No URLs, HTML, links, scripts or angle brackets in strings. Use \\n for line breaks. ≤160 characters per label/input, 2048 per block, numbers within ±1e9. ≤64 rows × 12 columns, 16 Data, 24 fields, 8 layout levels, 128 nodes besides root, 4096 characters per line, 32768 total.`

function control(id: string, kind: string, line: Line, defaults: Map<string, ViewValue>): ViewField {
  const name = fieldName(line.next())
  const initial = defaults.get(name)
  check(defaults.delete(name))
  line.need(',')
  if (kind === 'RadioGroup' || kind === 'SegmentedControl' || kind === 'Select') {
    const options = line.list(() => line.label(line.env.rich ? 80 : 32))
    line.need(',')
    const label = line.label()
    check(options.length >= 2 && options.length <= (kind === 'Select' ? 32 : 5) && new Set(options).size === options.length)
    check(typeof initial === 'string' && options.includes(initial))
    if (kind === 'RadioGroup' && line.take(',')) {line.need('"pills"')}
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
  if (kind === 'Slider') {
    check(typeof initial === 'number')
    line.need(',')
    const min = line.numeric()
    line.need(',')
    const max = line.numeric()
    line.need(',')
    const step = line.numeric()
    const unit = line.take(',') ? line.label(32) : undefined
    const ticks = Math.round((max - min) / step)
    check(min < max && step > 0 && ticks >= 1 && ticks <= 10_000)
    const slider = { id, name, kind, label, initial, min, max, step, unit } as const
    check(validViewValue(slider, max))
    return slider
  }
  if (kind === 'TextArea' || kind === 'DatePicker') {
    check(typeof initial === 'string')
    return { id, name, kind, label, initial }
  }
  check(kind === 'Checkbox' && typeof initial === 'boolean')
  const lineThrough = line.take(',') ? line.initial() : false
  check(typeof lineThrough === 'boolean')
  return { id, name, kind, label, initial, lineThrough }
}

type Build = (id: string, depth: number, parent: string) => ViewNode
function component(id: string, kind: string, line: Line, depth: number, build: Build): ViewNode {
  const children = () => {
    check(depth < (line.env.rich ? 8 : 4))
    return line.list(() => build(nameOf(line.next()), depth + 1, kind))
  }
  switch (kind) {
    case 'Col': case 'Row': case 'Card': case 'Tabs': return { id, kind, children: children() }
    case 'Grid': {
      const items = children()
      line.need(',')
      const columns = line.numeric()
      check(Number.isInteger(columns) && columns >= 1 && columns <= 4)
      return { id, kind, columns, children: items }
    }
    case 'TabItem': case 'ListItem': case 'Accordion': {
      const label = line.label()
      line.need(',')
      return { id, kind, label, children: children() }
    }
    case 'List': {
      const type = line.label()
      check(type === 'plain' || type === 'timeline' || type === 'steps')
      line.need(',')
      return { id, kind, type, children: children() }
    }
    default: return output(id, kind, line)
  }
}

function compile(program: string, rich: boolean): ViewProgram | null {
  try {
    check(typeof program === 'string' && program.length <= (rich ? 32_768 : 8192))
    const lines = program.split('\n')
    check(lines.length <= (rich ? 169 : 49))
    const defaults = new Map<string, ViewValue>()
    const env: Environment = { rich, remainingCells: 4096, fields: new Map(), data: new Map(), used: new Set() }
    const nodes = new Map<string, { kind: string; line: Line; field?: ViewField }>()
    const data = new Map<string, Line>()
    const fields: Array<ViewField> = []
    function build(id: string, depth: number, parent: string): ViewNode {
      const entry = nodes.get(id)
      check(entry && nodes.delete(id))
      const { kind, line, field } = entry
      check((parent === 'Tabs') === (kind === 'TabItem') && (parent === 'List') === (kind === 'ListItem'))
      if (field) {fields.push(field); return field}
      const node = component(id, kind, line, depth, build)
      line.need(')')
      line.end()
      return node
    }
    for (const source of lines) {
      check(source.length <= (rich ? 4096 : 512) && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(source))
      const match = /^(\$?[a-z]\w{0,31}) *= *(.+)$/.exec(source.trim())
      check(match)
      const [, id, rhs] = match
      const line = new Line(rhs, env)
      if (id.startsWith('$')) {
        const name = fieldName(id)
        check(nodes.size === 1 && !data.size && !defaults.has(name) && defaults.size < 24)
        defaults.set(name, line.initial())
        line.end()
        continue
      }
      nameOf(id)
      check(!nodes.has(id) && !data.has(id) && (nodes.size || id === 'root'))
      const kind = line.next()
      line.need('(')
      if (rich && kind === 'Data') {
        check(nodes.size === 1 && data.size < 16)
        data.set(id, line)
        continue
      }
      check(nodes.size <= (rich ? 128 : 24) && Object.hasOwn(rich ? components : basic, kind) && (id !== 'root' || kind === 'Col'))
      if (['Input', 'Checkbox', 'Collection', 'RadioGroup', 'Select', 'SegmentedControl', 'Slider', 'TextArea', 'DatePicker'].includes(kind)) {
        const field = control(id, kind, line, defaults)
        line.need(')')
        line.end()
        check(validViewValue(field, field.initial))
        env.fields.set(field.name, field)
        nodes.set(id, { kind, line, field })
      } else {nodes.set(id, { kind, line })}
    }
    for (const [id, line] of data) {
      env.data.set(id, line.rows())
      line.need(')')
      line.end()
    }
    const root = build('root', 0, '')
    check(!nodes.size && !defaults.size && fields.length && env.used.size === data.size)
    const collections = fields.filter(field => field.kind === 'Collection')
    check(collections.length <= 1)
    if (rich || collections.length) {check(new Set(fields.map(field => field.label.trim())).size === fields.length)}
    return { root, fields, capability: rich ? 'rich' : collections.length ? 'collections' : 'scalar' }
  } catch {return null}
}

/** Classify by the grammar accepted, not by a field heuristic. Existing readers must explicitly opt into richer programs. */
export function parseViewProgram(program: string, capability: ViewCapability = 'collections'): ViewProgram | null {
  const legacy = compile(program, false)
  if (legacy) {return capability === 'scalar' && legacy.capability === 'collections' ? null : legacy}
  return capability === 'rich' ? compile(program, true) : null
}
