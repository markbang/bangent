import { expect, test } from 'bun:test'
import { answerEditText, parseViewProgram, validViewValue, viewBasics, viewLanguage, viewText } from '../src'
import type { CurrentAnswer, ViewNode, ViewProgram, ViewValue, ViewValues } from '../src'

function parse(source: string) {
  const view = parseViewProgram(source, 'rich')
  if (!view) {throw new Error('Expected a valid view')}
  return view
}

function nodes(node: ViewNode): Array<ViewNode> {
  return 'children' in node ? [node, ...node.children.flatMap(nodes)] : [node]
}

function find(view: ViewProgram, id: string) {
  const node = nodes(view.root).find(item => item.id === id)
  if (!node) {throw new Error(`Missing node: ${id}`)}
  return node
}

function result(view: ViewProgram, id: string, values: ViewValues = new Map()) {
  const node = find(view, id)
  if (node.kind === 'Table' || node.kind === 'Chart' || node.kind === 'Svg') {return node.read(values)}
  if (node.kind === 'Title' || 'read' in node) {return viewText(node, values)}
  throw new Error(`Not an output: ${id}`)
}

function act(view: ViewProgram, id: string, values: ViewValues) {
  const node = find(view, id)
  if (!('act' in node)) {throw new Error(`Not an action: ${id}`)}
  return node.act(values)
}

const legacy = `root = Col([flag, note])
$flag = false
flag = Checkbox($flag, "Muted")
note = Text($flag ? "Quiet" : "On")`

test('model syntax actually runs; a richer client can still read both kinds of legacy answer', () => {
  const example = viewLanguage.split('Example:\n')[1].split('\nOnly these components:')[0]
  expect(parseViewProgram(example)).toBeNull()
  const view = parse(example)
  expect(view.capability).toBe('rich')
  for (const guide of [viewBasics, viewLanguage]) {expect(guide).toContain('Title(expr)')}
  expect(result(view, 'peak')).toBe('Peak: 18.0')
  expect(result(view, 'peak', new Map([['gain', 4]]))).toBe('Peak: 36.0')
  expect(result(view, 'plot')).toEqual([['Left', 14], ['Right', 18]])
  expect(result(view, 'sheet', new Map([['gain', 4]]))).toEqual([['Left', 28], ['Right', 36]])
  expect(parse(legacy).capability).toBe('scalar')
  const collection = 'root = Col([bin])\n$items = []\nbin = Collection($items, "Returns")'
  expect(parse(collection).capability).toBe('collections')
  expect(parseViewProgram(collection, 'scalar')).toBeNull()
  const pureExpression = legacy.replace('$flag ?', '@Toggle($flag) ?')
  expect(parseViewProgram(pureExpression)).toBeNull()
  expect(parse(pureExpression).capability).toBe('rich')
})

test('only the rich reader computes a heading, even when its expression uses basic syntax', () => {
  const source = `root = Col([duration, frames])
$frames = 180
duration = Title($frames / 24, "lg")
frames = Input($frames, "Frames", "number")`
  const fixed = source.replace('$frames / 24', '"Duration"')
  expect(parseViewProgram(fixed, 'scalar')?.capability).toBe('scalar')
  expect(find(parse(fixed), 'duration')).toMatchObject({ label: 'Duration' })
  expect(result(parse(fixed), 'duration', new Map([['frames', 24]]))).toBe('Duration')
  expect(parseViewProgram(source, 'scalar')).toBeNull()
  expect(parseViewProgram(source)).toBeNull()
  const view = parse(source)
  expect(view.capability).toBe('rich')
  expect(result(view, 'duration')).toBe('7.5')
  const draft = new Map<string, ViewValue | null>([['frames', 288]])
  expect(result(view, 'duration', draft)).toBe('12')
  draft.set('frames', null)
  expect(result(view, 'duration', draft)).toBe('—')
  draft.clear()
  expect(result(view, 'duration', draft)).toBe('7.5')
  const status = parse(legacy.replace('Text(', 'Title('))
  expect(result(status, 'note')).toBe('On')
  expect(result(status, 'note', new Map([['flag', true]]))).toBe('Quiet')
})

test('computed headings keep single-line bounds, reject unsafe output on every read and cannot rename controls', () => {
  const source = `root = Col([title, name, reset])
$name = "Reel"
title = Title($name + ": 1", "md")
name = Input($name, "Name", "text")
reset = Button("Clear", @Reset($name))`
  const view = parse(source)
  const values = new Map([['name', 'Cut']])
  expect(result(view, 'title', values)).toBe('Cut: 1')
  const reset = act(view, 'reset', values)
  if (reset?.kind !== 'change') {throw new Error('Missing reset')}
  expect(result(view, 'title', new Map([[reset.name, reset.value]]))).toBe('Reel: 1')
  for (const name of ['data', 'javascript', 'x'.repeat(158)]) {
    values.set('name', name)
    expect(result(view, 'title', values)).toBe('—')
  }
  for (const expr of ['" "', String.raw`"a\nb"`, '"<a>"', '"https:" + "/" + "/test"', `"x" + "${'x'.repeat(160)}"`,
    '$missing', '@Reset($name)', '1 / 0', '1000000000 + 1', '@Cell(1)', '('.repeat(17) + '1' + ')'.repeat(17)]) {
    expect(parseViewProgram(source.replace('$name + ": 1"', expr), 'rich')).toBeNull()
  }
  for (const label of ['"Name"', '"Clear"', '"md"']) {
    expect(parseViewProgram(source.replace(label, '$name'), 'rich')).toBeNull()
  }
})

test('line breaks can separate computed values without becoming blank output, labels or field defaults', () => {
  const source = String.raw`root = Col([cups, split])
$cups = 4
cups = Input($cups, "量杯", "number")
split = Text(@Join([[$cups], [$cups * 2]], 1, "\n"))`
  const view = parse(source)
  expect(result(view, 'split')).toBe('4\n8')
  expect(result(view, 'split', new Map([['cups', 3]]))).toBe('3\n6')
  const joined = source.replace(/@Join.+\)/, String.raw`"单份" + "\n" + $cups)`)
  expect(parseViewProgram(joined)).toBeNull()
  expect(result(parse(joined), 'split')).toBe('单份\n4')
  const newline = String.raw`\n`
  const blank = 'root = Col([note])\n$note = "\\n"\nnote = TextArea($note, "备注")'
  for (const bad of [
    blank, source.replace('量杯', newline), source.replace(/@Join.+\)/, String.raw`"\n")`),
    source.replace(newline, String.raw`\t`), source.replace(newline, '\n'), source.replace(newline, newline + 'https://invalid.test'),
    source.replace(newline, ' '.repeat(2048) + newline),
  ]) {expect(parseViewProgram(bad, 'rich')).toBeNull()}
})

const telemetry = `root = Col([controls, summary, tabs, distribution])
$scale = 1
$group = "All"
raw = Data([["Pulse", "A", 4], ["Echo", "B", 3], ["Bell", "A", 9]])
picked = Data(@Filter(raw, $group == "All" ? true : @Cell(2) == $group))
levels = Data(@Each(picked, [@Cell(1), @Round(@Cell(3) * $scale, 2)]))
controls = Card([scale, mode])
mode = SegmentedControl($group, ["All", "A", "B", "C"], "Track")
scale = Slider($scale, "Amplification", 0, 3, 0.1, "×")
summary = Grid([range, count, avg, total], 2)
range = Badge(@Default(@Min(levels, 2), 0) + "–" + @Default(@Max(levels, 2), 0))
count = Text(@Count(levels) + " " + @Plural(@Count(levels), "sample", "samples"))
avg = Callout(@Format(@Default(@Avg(levels, 2), 0), 2))
total = Text(@Sum(levels, 2))
tabs = Tabs([list, graph])
list = TabItem("Rank", [table])
graph = TabItem("Values", [chart])
table = Table(["Voice", "Level"], @Sort(levels, 2, "desc"))
chart = Chart("bar", "Amplitude", levels)
distribution = Chart("donut", "Samples per track", @GroupBy(picked, 2))`

test('local slider and segment jointly change typed cells, aggregates, sort and grouped curves without stale data', () => {
  const view = parse(telemetry)
  expect(view.fields.map(field => field.name)).toEqual(['scale', 'group'])
  expect(find(view, 'table')).toMatchObject({ headers: ['Voice', 'Level'], numeric: [false, true] })
  expect(result(view, 'distribution')).toEqual([['A', 2], ['B', 1]])
  expect(result(view, 'avg')).toBe('5.33')
  const values = new Map<string, ViewValue | null>([['scale', 2.5], ['group', 'A']])
  expect(result(view, 'table', values)).toEqual([['Bell', 22.5], ['Pulse', 10]])
  expect(result(view, 'chart', values)).toEqual([['Pulse', 10], ['Bell', 22.5]])
  expect(result(view, 'range', values)).toBe('10–22.5')
  expect(result(view, 'count', values)).toBe('2 samples')
  expect(result(view, 'total', values)).toBe('32.5')
  expect(result(view, 'avg', values)).toBe('16.25')
  values.set('group', 'B')
  expect(result(view, 'count', values)).toBe('1 sample')
  values.set('group', 'C')
  expect(result(view, 'table', values)).toEqual([])
  expect(result(view, 'avg', values)).toBe('0.00')
  expect(result(view, 'distribution', values)).toEqual([])
  values.set('group', 'All')
  for (const invalid of [null, 3.1, 0.01, -1, Number.NaN, '1', true]) {
    values.set('scale', invalid)
    expect(result(view, 'chart', values)).toBeNull()
    expect(result(view, 'avg', values)).toBe('—')
  }
  expect(result(view, 'total')).toBe('16')
  for (const style of ['bar', 'line', 'area', 'pie', 'donut']) {
    const plot = parse(telemetry.replace('"bar"', `"${style}"`))
    expect(result(plot, 'chart')).toEqual([['Pulse', 4], ['Echo', 3], ['Bell', 9]])
  }
})

const repair = `root = Col([parts, remaining, listed, status, grouped])
$parts = []
open = Data(@Filter($parts, @Toggle(@Cell(2))))
parts = Collection($parts, "待复核零件")
remaining = Table(["名称", "需校准"], @Each(open, [@Cell(1), @Includes(@Cell(1), "表")]))
listed = Text(@Default(@Join(open, 1, "、"), "无"))
status = Text(@Count($parts) == 0 ? "无" : @Percent(@Count(open), @Count($parts), 1))
grouped = Chart("pie", "状态", @GroupBy($parts, 2))`

test('checked rows change the remaining work, keep duplicates, and submit only the explicit snapshot', () => {
  const view = parse(repair)
  expect(result(view, 'remaining')).toEqual([])
  expect(result(view, 'listed')).toBe('无')
  const parts = [{ text: '电表', checked: false }, { text: '电表', checked: true }, { text: '灯', checked: false }]
  const values = new Map([['parts', parts]])
  expect(result(view, 'remaining', values)).toEqual([['电表', true], ['灯', false]])
  expect(result(view, 'listed', values)).toBe('电表、灯')
  expect(result(view, 'status', values)).toBe('66.7%')
  expect(result(view, 'grouped', values)).toEqual([[false, 2], [true, 1]])
  const membership = parse(repair.replace('Text(@Default(@Join(open, 1, "、"), "无"))', 'Text(@Includes(open, 1, "电表"))'))
  expect(result(membership, 'listed', values)).toBe('true')
  const current = { id: 'x', revision: 'a', program: repair, values: [{ name: 'parts', value: [] }] }
  expect(answerEditText(current, [{ name: 'parts', value: parts }])).toBe('待复核零件：\n☐ 电表\n☑ 电表\n☐ 灯')
  parts[0].checked = true
  expect(result(membership, 'listed', values)).toBe('false')
  expect(result(view, 'listed', values)).toBe('灯')
  expect(result(view, 'status', values)).toBe('33.3%')
  parts[0].text = 'bad\nrow'
  expect(result(view, 'remaining', values)).toBeNull()
})

const stencil = `root = Col([bar, note, diagram, timeline, reset, plus, flip, copy])
$width = 3
$dark = true
$size = "Fine"
$day = "2028-02-29"
$note = ""
bar = Row([width, dark, type, day])
width = Slider($width, "Width", 1, 10, 1)
dark = Checkbox($dark, "Dark")
type = Select($size, ["Fine", "Wide"], "Nib")
day = DatePicker($day, "Dry by")
note = TextArea($note, "Ink")
diagram = Svg("Test stroke", 100, 50, [Rect(1,1,$width*8,8), Circle(20,20,$width), Line(0,35,50,35), SvgText(1,45,$size + $width)])
timeline = List("timeline", [prepare])
prepare = ListItem("Trace", [details])
details = Accordion("Details", [intro, rule, code, line])
intro = Markdown("**Pens**\\nUse the tray.")
rule = Divider()
code = Code("ink = 3")
line = Quote(@Default($note, "No ink"))
reset = Button("Reset", @Reset($width))
plus = IconButton("Increase", @Set($width, @Clamp($width + 1, 1, 10)))
flip = Pressable("Switch", @Toggle($dark))
copy = Button("Copy", @CopyToClipboard($day + " · " + $size))`

test('local actions are inert effects; edits and single-field suggestions reuse the same validation and leave other values alone', () => {
  const view = parse(stencil)
  const values = new Map<string, ViewValue>([['width', 7], ['size', 'Wide']])
  expect(result(view, 'diagram', values)).toEqual([
    { kind: 'Rect', x: 1, y: 1, w: 56, h: 8 }, { kind: 'Circle', cx: 20, cy: 20, r: 7 },
    { kind: 'Line', x1: 0, y1: 35, x2: 50, y2: 35 }, { kind: 'SvgText', x: 1, y: 45, text: 'Wide7' },
  ])
  expect(find(view, 'intro')).toMatchObject({ text: '**Pens**\nUse the tray.' })
  expect(act(view, 'plus', values)).toEqual({ kind: 'change', name: 'width', value: 8 })
  expect(act(view, 'reset', values)).toEqual({ kind: 'change', name: 'width', value: 3 })
  expect(act(view, 'flip', values)).toEqual({ kind: 'change', name: 'dark', value: false })
  expect(act(view, 'copy', values)).toEqual({ kind: 'copy', text: '2028-02-29 · Wide' })
  expect([...values]).toEqual([['width', 7], ['size', 'Wide']])
  const current: CurrentAnswer = { id: 'x', revision: 'b', program: stencil, values: Array.from(values, ([name, value]) => ({ name, value })) }
  expect(answerEditText(current, [{ name: 'day', value: '2029-01-05' }])).toBe('Dry by：2029-01-05')
  expect(answerEditText(current, [{ name: 'note', value: 'Blue\nblack' }])).toBe('Ink：Blue\nblack')
  expect(answerEditText(current, [{ name: 'width', value: 6 }, { name: 'day', value: '2029-02-29' }])).toBe('')
  expect(answerEditText(current, [{ name: 'size', value: 'Wide' }])).toBe('')
  expect(answerEditText(current, [{ name: 'size', value: 'Missing' }])).toBe('')
  expect(current.values).toEqual([{ name: 'width', value: 7 }, { name: 'size', value: 'Wide' }])
  for (const invalid of ['2029-02-29', '0000-01-01', '2028-02-30', '2028-2-9', '2028-11-31']) {
    expect(validViewValue(view.fields[3], invalid)).toBe(false)
  }
  expect(act(view, 'plus', new Map([['width', 12]]))).toBeNull()
  expect(result(view, 'diagram', new Map([['width', null]]))).toBeNull()
})

test('only a successfully evaluated blank copy is idle; it never produces an effect', () => {
  const copy = (expr: string) => {
    const view = parse(stencil.replace('$day + " · " + $size', expr))
    const node = find(view, 'copy')
    if (!('act' in node) || !node.resolve) {throw new Error('Expected a copy action')}
    return { resolve: node.resolve, act: node.act }
  }
  const defaults = new Map<string, ViewValue | null>()
  for (const expr of ['$note', String.raw`$note + " \n"`, '@Join(@Filter([[1]], false), 1, " ")']) {
    const action = copy(expr)
    expect(action.resolve(defaults)).toBe('empty')
    expect(action.act(defaults)).toBeNull()
  }
  for (const [expr, text] of [['$note', '  青墨  '], ['0', '0'], ['false', 'false']]) {
    const action = copy(expr)
    const values = new Map([['note', text]])
    expect(action.resolve(values)).toEqual({ kind: 'copy', text })
    expect(action.act(values)).toEqual({ kind: 'copy', text })
  }
  for (const expr of ['"data" + ":item"', '1 / 0', '$note + $note']) {
    const action = copy(expr)
    const values = new Map([['note', 'x'.repeat(1025)]])
    expect(action.resolve(values)).toBeNull()
    expect(action.act(values)).toBeNull()
  }
  expect(copy('$note').resolve(new Map([['note', null]]))).toBeNull()
  const invalidSet = find(parse(stencil.replace('@Clamp($width + 1, 1, 10)', '$width + 10')), 'plus')
  if (!('act' in invalidSet)) {throw new Error('Expected a local action')}
  expect(invalidSet.resolve?.(defaults)).toBeNull()
  expect(invalidSet.act(defaults)).toBeNull()
})

test('reject invalid layouts, actions, unsafe text, missing data, wrong column types and invalid calculations as a unit', () => {
  for (const [source, from, to] of [
    [telemetry, 'Tabs([list, graph])', 'Tabs([table, graph])'], [telemetry, 'Tabs([list, graph])', 'Row([list, graph])'],
    [telemetry, '"Track"', '"Amplification"'], [telemetry, '3, 0.1', '3, 0'], [telemetry, '3, 0.1', '3, 0.7'],
    [telemetry, '@Cell(3)', '@Cell(4)'], [telemetry, '@Cell(1)', '@Cell(0)'], [telemetry, '"A", 9', '"A", "9"'],
    [telemetry, '"Rank"', '$group'], [telemetry, '"Amplitude"', '$group'], [telemetry, '"Voice", "Level"', '"Voice", $group'],
    [stencil, '"Trace"', '$size'], [stencil, '"Details"', '$size'], [stencil, '"Test stroke"', '$size'],
    [telemetry, '"A", 9', '"A"'], [telemetry, '"Voice", "Level"', '"Voice"'], [telemetry, '"bar"', '"html"'],
    [telemetry, '"Amplitude", levels', '"Amplitude", raw'], [telemetry, '"Amplitude", levels', '"Amplitude", [[1, "2"]]'],
    [telemetry, 'picked = Data(@Filter(raw', 'picked = Data(@Filter(picked'], [telemetry, 'levels = Data', 'dead = Data([[0]])\nlevels = Data'],
    [telemetry, '@Sum(levels, 2)', '@Sum(levels, 1)'], [telemetry, '@Sum(levels, 2)', '@Default(3 / 0, 1)'],
    [telemetry, '@Sum(levels, 2)', '@Cell(2)'], [telemetry, '@Sum(levels, 2)', 'raw[0]'],
    [stencil, 'List("timeline"', 'List("action"'], [stencil, 'Rect(1', 'Image(1'], [stencil, '100, 50', '9999, 50'],
    [stencil, '1,$width*8', '1,$width*9000'], [stencil, '1,$width*8', '1,$width-5'], [stencil, '"Reset"', '"https://example.test"'],
    [stencil, 'ink = 3', '<script>'], [stencil, 'ink = 3', '[item](/private)'], [stencil, 'ink = 3', 'a\u202eb'],
    [stencil, '@Toggle($dark)', '@Toggle($note)'], [stencil, '@Reset($width)', '@Submit($width)'],
    [stencil, '@CopyToClipboard($day', '@CopyToClipboard(window.location'], [stencil, '@Set($width', '@Set($note'],
    [stencil, '"2028-02-29"', '"2028-02-30"'], [stencil, '"Fine", "Wide"', '"Fine", "Fine"'],
    [repair, '@Toggle(@Cell(2))', '@Toggle(@Cell(1))'], [repair, '[]', '["a"]'],
  ]) {
    expect(source.includes(from)).toBe(true)
    expect(parseViewProgram(source.replace(from, () => to), 'rich')).toBeNull()
  }
})

function page(count: number) {
  const ids = Array.from({ length: count }, (_, i) => `p${i}`)
  return `root = Col([flag,${ids.join(',')}])\n$flag = true\nflag = Checkbox($flag, "Ready")\n${ids.map(id => `${id} = Text("${'x'.repeat(170)}")`).join('\n')}`
}

function deep(count: number) {
  const cards = Array.from({ length: count }, (_, i) => `${i ? `c${i}` : 'note'} = Card([c${i + 1}])`)
  return legacy.replace('note = Text', cards.join('\n') + `\nc${count} = Text`)
}

test('page size and expression work are bounded independently, including data-dependent expansion', () => {
  expect(nodes(parse(page(127)).root)).toHaveLength(129)
  expect(parseViewProgram(page(128), 'rich')).toBeNull()
  expect(parseViewProgram(page(127).replaceAll('x'.repeat(170), 'x'.repeat(340)), 'rich')).toBeNull()
  expect(parse(deep(7)).capability).toBe('rich')
  expect(parseViewProgram(deep(8), 'rich')).toBeNull()
  for (const huge of ['('.repeat(17) + '1' + ')'.repeat(17), '9 * 1000000000', `"${'x'.repeat(2049)}"`, '1+'.repeat(520) + '1']) {
    expect(parseViewProgram(telemetry.replace('@Sum(levels, 2)', huge), 'rich')).toBeNull()
  }
  const large = Array.from({ length: 64 }, () => '[1]').join(',')
  const expand = `root = Col([f, table])
$all = false
data = Data([${large}])
active = Data(@Filter(data, $all))
f = Checkbox($all, "Expand")
table = Table(["Size"], @Each(active, [@Sum(data, 1) + @Sum(data, 1)]))`
  const view = parse(expand)
  expect(result(view, 'table')).toEqual([])
  expect(result(view, 'table', new Map([['all', true]]))).toBeNull()
  expect(result(view, 'table')).toEqual([])
  expect(parseViewProgram(expand.replace('[1]', '[1],[1]'), 'rich')).toBeNull()
  const ids = Array.from({ length: 65 }, (_, i) => `r${i}`)
  const repeated = expand.replace('f, table', `f, ${ids.join(', ')}`).replace(/table = .+/, ids.map(id => `${id} = Table(["X"], active)`).join('\n'))
  expect(parseViewProgram(repeated, 'rich')).toBeNull()
  expect(parse(repeated.replace(', r64]', ']').split('\nr64 =')[0]).capability).toBe('rich')
})

test('blank fields, bounded multiline content and decimal endpoints work without widening the legacy reader', () => {
  const form = `root = Col([a, b, c])
$a = ""
$b = 0.2
a = Input($a, "Meter", "text")
b = Slider($b, "Threshold", 0.2, 0.3, 0.1)
c = Badge(@Default($a, "Unnamed"))`
  expect(parseViewProgram(form)).toBeNull()
  const view = parse(form)
  expect(result(view, 'c')).toBe('Unnamed')
  expect(result(view, 'c', new Map([['a', 'Quill']]))).toBe('Quill')
  expect(validViewValue(view.fields[1], 0.3)).toBe(true)
  expect(validViewValue(view.fields[1], 0.25)).toBe(false)
  const area = parse(stencil).fields[4]
  expect(validViewValue(area, 'x'.repeat(2048))).toBe(true)
  for (const bad of ['x'.repeat(2049), '[read](/local)', 'https://example.test', 'ok\n\u202ebad']) {
    expect(validViewValue(area, bad)).toBe(false)
  }
  expect(parseViewProgram(form.replace('0.3, 0.1', '0.3, 100000000'), 'rich')).toBeNull()
})
