import { parseViewProgram } from '@bangent/protocol'
import type { CurrentAnswer, ViewNode, ViewValue } from '@bangent/protocol'
import { expect, test } from 'bun:test'
import { studio } from '../e2e/studio-fixture'
import { chartSeries, sector } from '../src/chat/answer-chart'
import { answerDraft, retainInputs } from '../src/chat/answer-draft'

function sheet() {
  const program = parseViewProgram(studio, 'rich')
  if (program?.capability !== 'rich') {throw new Error('Invalid studio program')}
  const { fields } = program
  const saved = new Map(fields.map(field => [field.name, field.initial]))
  const current: CurrentAnswer = { id: 'print', revision: 'r1', program: studio, values: [...saved].map(([name, value]) => ({ name, value })) }
  const all = new Map<string, ViewNode>()
  function add(node: ViewNode) {
    all.set(node.id, node)
    if ('children' in node) {node.children.forEach(add)}
  }
  add(program.root)
  const inputs = new Map<string, ViewValue>()
  const draft = () => answerDraft(fields, inputs, saved)
  function read(id: string) {
    const node = all.get(id)
    if (!node || !('read' in node) || !node.read) {throw new Error('Missing output')}
    return node.read(draft().values)
  }
  function act(id: string) {
    const node = all.get(id)
    if (!node || !('act' in node)) {throw new Error('Missing action')}
    const effect = node.act(draft().values)
    if (effect?.kind === 'change') {inputs.set(effect.name, effect.value)}
    return effect
  }
  return { current, fields, saved, inputs, draft, read, act }
}

test('a single local projection drives every medium and the removable preview includes only changed fields in page order', () => {
  const { current, inputs, draft, read, act } = sheet()
  expect(draft().preview(current)).toBeUndefined()
  inputs.set('items', [{ text: '压辊', checked: true }, { text: '压辊', checked: false }])
  inputs.set('series', '飞鸟')
  inputs.set('run', 3)
  inputs.set('margin', '0')
  expect(read('remaining')).toBe('已备：1')
  expect(read('title')).toBe('版画工作室 · 1 款各印 3 次')
  expect(read('status')).toBe('印张：18')
  for (const id of ['bars', 'area', 'line', 'pie', 'ring', 'table']) {expect(read(id)).toEqual([['飞鸟', 18]])}
  expect(read('guide')).toContainEqual({ kind: 'Rect', x: 0, y: 2, w: 80, h: 36 })
  expect(act('copy')).toEqual({ kind: 'copy', text: '印张：18' })
  const first = draft().preview(current)
  expect(first?.text).toBe('印次：3\n图版：飞鸟\n留白：0\n工具：\n☑ 压辊\n☐ 压辊')
  expect(first?.answerEdit.changes.map(item => item.name)).toEqual(['run', 'series', 'margin', 'items'])
  act('preset')
  expect(read('status')).toBe('印张：6')
  expect(read('title')).toBe('版画工作室 · 1 款各印 1 次')
  act('reset')
  expect(read('title')).toBe('版画工作室 · 1 款各印 2 次')
  act('toggle')
  expect(draft().preview(current)?.answerEdit.changes.map(item => item.name)).toEqual(['series', 'proof', 'margin', 'items'])
  expect(first?.answerEdit.changes[0]).toEqual({ name: 'run', value: 3 })
  inputs.set('series', '新稿')
  expect(read('bars')).toEqual([])
  expect(read('status')).toBe('印张：0')
})

test('invalid controls immediately invalidate related media and block partial previews; later typing survives a confirmation', () => {
  const { current, inputs, fields, saved, read, draft } = sheet()
  inputs.set('day', '2027-02-12')
  inputs.set('paper', '粗纹')
  inputs.set('notes', '下一组\n继续试色')
  inputs.set('margin', '')
  expect(read('guide')).toBeNull()
  expect(read('tip')).toBe('纸张：粗纹')
  expect(draft().preview(current)).toBeUndefined()
  inputs.set('margin', '3.0')
  inputs.set('day', '2027-02-29')
  expect(draft().values.get('day')).toBeNull()
  expect(draft().ready).toBe(false)
  inputs.set('day', '2028-02-29')
  expect(draft().preview(current)?.text).toBe('印制日：2028-02-29\n纸张：粗纹\n批注：下一组\n继续试色')
  const confirmed = new Map(saved).set('day', '2028-02-29').set('notes', inputs.get('notes')!).set('paper', '粗纹')
  inputs.set('notes', '重新上墨')
  const retained = retainInputs(fields, inputs, saved, confirmed)
  expect(retained.has('day')).toBe(false)
  const next = { ...current, revision: 'r2', values: [...confirmed].map(([name, value]) => ({ name, value })) }
  expect(answerDraft(fields, retained, confirmed).preview(next)?.answerEdit).toEqual({
    id: 'print', revision: 'r2', changes: [{ name: 'notes', value: '重新上墨' }],
  })
})

test('signed magnitudes share a true zero, sectors cover one turn and empty or single samples stay finite', () => {
  const signed = chartSeries([['a', -5], ['b', 0], ['c', 15]])
  expect(signed.zero).toBe(0.25)
  expect(signed.points.map(point => point.level)).toEqual([0, 0.25, 1])
  const split = chartSeries([['a', 4], ['b', 0], ['c', 12]])
  expect(split.points.map(point => [point.start, point.end])).toEqual([[0, 0.25], [0.25, 0.25], [0.25, 1]])
  expect(chartSeries([['a', 0]]).points[0]).toMatchObject({ position: 0.5, level: 0, start: 0, end: 0 })
  expect(chartSeries([]).points).toEqual([])
  for (const hole of [false, true]) {
    const circle = sector(0, 1, hole)
    expect(circle).not.toMatch(/NaN|Infinity/)
    expect(circle.match(/A/g)).toHaveLength(hole ? 4 : 2)
  }
})
