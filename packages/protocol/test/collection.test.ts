import { expect, test } from 'bun:test'
import { answerEditText, collectionLimit, parseViewProgram, sameViewValue, validViewValue } from '../src'
import type { CollectionItem, CurrentAnswer } from '../src'

const program = `root = Col([rows])
$items = []
rows = Collection($items, "器材")`
const rows = [{ text: '线缆', checked: false }, { text: '线缆', checked: true }]
const edit = (value: Array<CollectionItem>) => [{ name: 'items', value }]
const current: CurrentAnswer = { id: 'a', revision: 'b', program, values: edit([]) }

test('an empty collection is one field, not a scalar, expression or prefilled template', () => {
  expect(parseViewProgram(program)?.fields).toEqual([{ id: 'rows', name: 'items', kind: 'Collection', label: '器材', initial: [] }])
  for (const initial of ['false', '"name"', '1', '["name"]', '[[]]', '[1]', '[] + []']) {
    expect(parseViewProgram(program.replace('[]', initial))).toBeNull()
  }
  for (const control of ['Input($items, "a", "text")', 'Checkbox($items, "a")', 'Collection($items, "a", true)']) {
    expect(parseViewProgram(program.replace(/Collection.+/, control))).toBeNull()
  }
  const extra = program.replace('[rows]', '[rows, more]')
  expect(parseViewProgram(`${extra}\nmore = Text($items ? "a" : "b")`)).toBeNull()
  const mixed = extra.replace('$items = []', '$items = []\n$other = false')
  expect(parseViewProgram(`${mixed}\nmore = Checkbox($other, "OK")`)?.fields).toHaveLength(2)
  expect(parseViewProgram(`${mixed}\nmore = Checkbox($other, "器材")`)).toBeNull()
  expect(parseViewProgram(`${mixed.replace('false', '[]')}\nmore = Collection($other, "more")`)).toBeNull()
})

test('only canonical bounded rows may be submitted, with no partial edit', () => {
  const field = parseViewProgram(program)?.fields[0]
  if (!field) {throw new Error('Expected a collection')}
  const item = { text: '甲'.repeat(160), checked: false }
  expect(collectionLimit).toBe(24)
  expect(validViewValue(field, Array.from({ length: collectionLimit }, () => item))).toBe(true)
  for (const invalid of [null, false, '[]', [null], [item.text], [rows], [{}], [{ text: 'a' }], [{ ...item, checked: 1 }], [{ ...item, checked: 'false' }], [{ ...item, id: 'a' }], Array.from({ length: 25 }, () => item)]) {
    expect(validViewValue(field, invalid)).toBe(false)
  }
  for (const text of ['', '  ', ' a', 'a ', 'a\nb', '<b>', 'https://example.test', 'a\u202eb', '甲'.repeat(161)]) {
    expect(answerEditText(current, edit([...rows, { text, checked: true }]))).toBe('')
  }
})

test('collection punctuation follows the label, not the entries or the scalar format', () => {
  const english = { ...current, program: program.replace('器材', 'Print samples') }
  const mixed = { ...current, program: program.replace('器材', 'USB 器材') }
  expect(answerEditText(english, edit(rows))).toBe('Print samples:\n☐ 线缆\n☑ 线缆')
  expect(answerEditText({ ...english, values: edit(rows) }, edit([]))).toBe('Print samples (0)')
  expect(answerEditText(mixed, edit([{ text: 'Cable', checked: true }]))).toBe('USB 器材：\n☑ Cable')
  expect(answerEditText({ ...mixed, values: edit(rows) }, edit([]))).toBe('USB 器材（0）')
  const scalar = { ...current, program: 'root = Col([name])\n$title = "One"\nname = Input($title, "Title", "text")', values: [{ name: 'title', value: 'One' }] }
  expect(answerEditText(scalar, [{ name: 'title', value: 'Two' }])).toBe('Title：Two')
})

test('preview distinguishes order and state, preserves duplicates and makes an explicit clear readable', () => {
  expect(answerEditText(current, edit([]))).toBe('')
  expect(answerEditText(current, edit(rows))).toBe('器材：\n☐ 线缆\n☑ 线缆')
  const saved = { ...current, values: edit(rows) }
  expect(answerEditText(saved, edit([{ checked: false, text: '线缆' }, { ...rows[1] }]))).toBe('')
  expect(sameViewValue(rows, [...rows].reverse())).toBe(false)
  expect(sameViewValue(rows, [rows[0], rows[0]])).toBe(false)
  expect(sameViewValue(rows, [{ ...rows[0], text: '电缆' }, rows[1]])).toBe(false)
  expect(answerEditText(saved, edit([...rows].reverse()))).toBe('器材：\n☑ 线缆\n☐ 线缆')
  expect(answerEditText(saved, edit([]))).toBe('器材（0）')
})
