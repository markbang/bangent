import { expect, test } from 'bun:test'
import { parseViewProgram, validViewValue, viewLanguage, viewText } from '../src'
import type { ViewNode, ViewValue } from '../src'

const mix = `root = Col([heading, controls, note, total])
$count = 2
$extra = false
$unit = "克"
$name = "面粉"
heading = Title("烘焙")
controls = Row([people, add, measure])
add = Checkbox($extra, "加量", true)
people = Input($count, "人数", "number")
measure = RadioGroup($unit, ["克", "千克"], "单位")
note = Input($name, "原料", "text")
total = Text($name + " " + @Round($count * ($extra ? 125 : 100) / ($unit == "克" ? 1 : 1000), 2) + $unit)`

function result(root: ViewNode, values: ReadonlyMap<string, ViewValue | null>): Array<string> {
  if ('children' in root) {return root.children.flatMap(node => result(node, values))}
  return root.kind === 'Text' ? [viewText(root, values)] : []
}

function parsed(source: string) {
  const view = parseViewProgram(source)
  if (!view) {throw new Error('Expected a usable answer view')}
  return view
}

test('layout order and dependent results follow typed local fields, not definition order', () => {
  const { fields, root } = parsed(mix)
  expect(fields.map(field => field.name)).toEqual(['count', 'extra', 'unit', 'name'])
  expect(root).toMatchObject({ kind: 'Col', children: [{ kind: 'Title' }, { kind: 'Row' }, { kind: 'Input' }, { kind: 'Text' }] })
  for (const component of ['Title', 'Col', 'Row', 'Text', 'Input', 'Checkbox', 'RadioGroup']) {expect(viewLanguage).toContain(`${component}(`)}
  const edits = new Map<string, ViewValue | null>()
  expect(result(root, edits)).toEqual(['面粉 200克'])
  edits.set('count', 4)
  edits.set('extra', true)
  edits.set('unit', '千克')
  edits.set('name', '燕麦')
  expect(result(root, edits)).toEqual(['燕麦 0.5千克'])
  for (const [index, bad] of [Number.NaN, 1, '盎司', '   '].entries()) {
    expect(validViewValue(fields[index], bad)).toBe(false)
    expect(result(root, new Map([[fields[index].name, bad]]))).toEqual(['—'])
  }
  for (const bad of ['', 'a\nb', 'a\u202eb', '<a>', 'https://example.test', 'a'.repeat(161)]) {
    expect(validViewValue(fields[3], bad)).toBe(false)
  }
  expect(result(root, new Map())).toEqual(['面粉 200克'])
})

test('budget, checklist and guarded division keep useful results and never concatenate invalid numbers', () => {
  const { root } = parsed(`root = Col([heading, budget, people, stay, rest, share, guard])
$budget = 6000
$people = 2
heading = Title("旅行预算", "lg")
budget = Input($budget, "总预算（元）", "number")
people = Input($people, "人数", "number")
stay = Text("住宿 · ¥" + @Round($budget * 0.4, 2))
rest = Text("其余 · ¥" + @Round($budget * 0.6, 2))
share = Text("人均 · ¥" + @Round($budget / $people, 2))
guard = Text($people != 0 ? $budget / $people : 0)`)
  expect(result(root, new Map())).toEqual(['住宿 · ¥2400', '其余 · ¥3600', '人均 · ¥3000', '3000'])
  expect(result(root, new Map([['people', 0]]))).toEqual(['住宿 · ¥2400', '其余 · ¥3600', '—', '0'])
  for (const people of [null, 0.0000001, Infinity, -Infinity, 1_000_000_001]) {
    expect(result(root, new Map([['people', people]])).slice(2)).toEqual(['—', '—'])
  }
  const { fields } = parsed('root = Col([walk, taxi])\n$a = false\n$b = true\nwalk = Checkbox($a, "Walk", true)\ntaxi = Checkbox($b, "Taxi")')
  expect(fields.map(field => field.kind === 'Checkbox' && field.lineThrough)).toEqual([true, false])
})

test('no recovery from unreachable, repeated, cyclic, unbounded, ill-typed or executable fragments', () => {
  for (const [from, to] of [
    ['controls, note', 'controls, controls, note'], ['heading, ', ''], ['note, total', 'note, missing'],
    ['people, add', 'controls, add'], ['people, add', 'root, add'], ['people, add', 'add'],
    ['"克", "千克"', '"克", "克"'], ['"克", "千克"', '"千克", "斤"'], ['"千克"', '"千克", "斤", "a", "b", "c"'],
    ['$extra = false', '$extra = 0'], ['$count = 2', '$count = 2\n$x = 3'], ['$count = 2', '$count = 2\n$count = 3'],
    ['125 : 100', '125 : "100"'], ['* ($extra', '* ($name'], ['* ($extra', '* ($x'], ['@Round(', '@ToAssistant('],
    ['@Round(', 'fetch('], ['@Round(', 'eval('], ['@Round(', '@Round((('], ['@Round(', '@Round($count[1] + '],
    ['@Round(', '@Round($count.x + '], [', 2) +', ', 5) +'], [' / ($unit', ' / 0 / ($unit'], ['* ($extra', '* 1000000000 * ($extra'],
    ['"面粉"', '"<script>"'], ['"面粉"', '"javascript:alert(1)"'], ['"面粉"', '"https://example.test"'],
    ['"面粉"', `"${'x'.repeat(161)}"`], ['"面粉"', String.raw`"a\nb"`], ['Title(', 'Launch('], ['"烘焙"', '"烘焙" + @Set($x, 7)'],
    ['controls = Row', 'controls = Row([a])\na = Col([b])\nb = Row([c])\nc = Row'], ['= Row', `=${' '.repeat(512)}Row`],
  ]) {
    expect(mix.includes(from)).toBe(true)
    expect(parseViewProgram(mix.replace(from, () => to))).toBeNull()
  }
  for (const bad of [mix.slice(0, -1), mix.repeat(25), mix + '\nroot = Col([heading])', mix + ';', 'root = Col([t])\nt = Text("no controls")']) {
    expect(parseViewProgram(bad)).toBeNull()
  }
})
