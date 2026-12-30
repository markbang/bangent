import { expect, test } from 'bun:test'
import { parseViewProgram } from '../../packages/protocol/src/view-program'
import { readTask, verifyPreview } from './browser-actions'
import { sectionPlan, verifySection } from './section'
import type { Area, Entry, Section } from './section'
import { exhibitions } from './section-fixture'

const task = { intent: 'edit' as const, prompt: '整理布展交接单。', target: ['版画'], section: true as const, value: '毛边纸\n宣纸' }

test('only explicit text edits opt into a visible section; intent and sample boundaries stay strict', () => {
  expect(readTask(JSON.stringify(task))).toEqual(task)
  for (const override of [{ target: undefined }, { target: [] }, { target: [' '] }, { section: false }, { value: 2 }, { value: '' },
    { samples: [1, 2] }, { items: ['a', 'b', 'c'] }, { metric: {} }, { followUp: '/new' }]) {
    expect(() => readTask(JSON.stringify({ ...task, ...override }))).toThrow()
  }
  for (const intent of ['text', 'code', 'plan', 'checklist', 'number']) {
    expect(() => readTask(JSON.stringify({ prompt: task.prompt, intent, section: true }))).toThrow('task-keys')
  }
  for (const program of exhibitions.values()) {expect(parseViewProgram(program, 'rich')?.capability).toBe('rich')}
})

const areas: Array<Area> = [
  { key: 'a', kind: 'heading', label: '版画展位', parents: [] },
  { key: 'b', kind: 'item', label: '接待桌', parents: ['a'] },
  { key: 'c', kind: 'heading', label: '陶器展位', parents: [] },
]
const entry = (key: string, label: string, path: Array<string>): Entry => ({ key, label, path, row: 'r', value: '版画', kind: 'text', editable: true })
const entries = [entry('0', '摘要', []), { ...entry('1', '物料', ['a', 'b']), kind: 'textarea' },
  entry('2', '注意事项', ['a', 'b']), entry('3', '摆放位置', ['c'])]

test('a title owns nested rows, not earlier text values or fields after a sibling heading', () => {
  expect(sectionPlan(areas, entries, task.target)).toEqual({ key: '1', candidates: ['1', '2'], owner: 'a' })
  expect(sectionPlan(areas, entries, ['接待'])).toEqual({ key: '1', candidates: ['1', '2'], owner: 'b' })
  expect(sectionPlan(areas, entries, ['陶器'])).toEqual({ key: '3', candidates: ['3'], owner: 'c' })
  expect(() => sectionPlan(areas, entries, ['展位'])).toThrow('ambiguous-section')
  expect(() => sectionPlan(areas, entries, ['锁柜'])).toThrow('no-section-field')
  expect(() => sectionPlan(areas, [entry('1', '版画', ['c'])], task.target)).toThrow('no-section-field')
  const unavailable = entries.map(e => ({ ...e, editable: e.key !== '1' }))
  expect(sectionPlan(areas, unavailable, task.target).key).toBe('2')
  expect(() => sectionPlan(areas, unavailable.filter(e => e.key !== '2'), task.target)).toThrow('no-section-field')
  verifyPreview({ label: '物料', value: task.value }, `物料：${task.value}`)
  expect(() => verifyPreview({ label: '物料', value: task.value }, `摘要：${task.value}`)).toThrow('field-preview')
})

test('inline fields require one coherent run of visible labels, never a matching default or separate rows', () => {
  const desk = entry('1', '挂画位置', []), note = entry('2', '挂画备注', [])
  const plan = (other: Entry) => sectionPlan([], [entries[0], desk, other], ['挂画'])
  expect(plan(note)).toEqual({ owner: 'inline', key: '1', candidates: ['1', '2'] })
  for (const drift of [{ path: ['x'] }, { row: 's' }, { label: '临时挂画' }]) {
    expect(() => plan({ ...note, ...drift })).toThrow('ambiguous-section')
  }
  expect(() => plan({ ...note, label: desk.label })).toThrow('section-label')
  expect(() => sectionPlan([], entries, ['版画'])).toThrow('no-section-field')
})

test('tab ownership beats a stray label; all values, panel identity and chosen ordinal survive confirmation and reopen', () => {
  const panels: Array<Area> = [{ key: 'x', kind: 'tab', label: '木工', parents: [], list: 't' },
    { key: 'y', kind: 'tab', label: '摄影', parents: [], list: 't' }, { key: 's', kind: 'heading', label: '摄影设备', parents: ['y'] }]
  const inputs = [entry('0', '摄影登记', []), entry('1', '工具', ['x']), entry('2', '设备', ['y', 's']), entry('3', '备注', ['y', 's'])]
  const plan = sectionPlan(panels, inputs, ['摄影'])
  expect(plan).toEqual({ owner: 'y', key: '2', candidates: ['2', '3'] })
  expect(() => sectionPlan(panels, inputs, ['摄影', '木工'])).toThrow('ambiguous-section')
  expect(() => sectionPlan(panels, inputs.slice(0, 2), ['摄影'])).toThrow('no-section-field')
  const pick = { ...plan, index: 1, kind: 'text', label: '设备', value: inputs[2].value }
  const before: Section = { areas: panels, entries: inputs, visits: [], pick }
  const value = '裱框台'
  const after = { ...before, entries: inputs.map(e => e.key === '2' ? { ...e, value } : e), pick: { ...pick, value } }
  verifySection(before, after, value)
  for (const drift of [before, { ...after, areas: panels.slice(1) }, { ...after, pick: { ...after.pick, index: 0 } },
    { ...after, entries: after.entries.slice(1) }, { ...after, entries: after.entries.map(e => e.key === '1' ? { ...e, value: '空' } : e) }]) {
    expect(() => verifySection(before, drift, value)).toThrow('section-drift')
  }
})
