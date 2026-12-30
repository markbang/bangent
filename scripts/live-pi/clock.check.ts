import { expect, test } from 'bun:test'
import { parseViewProgram } from '../../packages/protocol/src/view-program'
import { readTask } from './browser-actions'
import { clockFields, clockPlan } from './clock'
import { clockReview, verifyClock } from './clock-evidence'
import type { ClockEvidence } from './clock-evidence'
import { bindery } from './clock-fixture'
import { sectionPlan } from './section'
import type { Area, Entry, Section } from './section'

const aliases = { morning: ['早班', 'Morning'], afternoon: ['晚班', 'Afternoon'] }
const value = '核对书脊'
const task = { intent: 'edit', section: true, target: aliases.morning, value, clock: { afternoon: aliases.afternoon },
  prompt: '整理装订坊的交接班表。', followUp: '保留早班，晚班改为清点封面。' }

test('only explicit section edits accept two disjoint lists of period aliases; no prompt rewriting', () => {
  for (const followUp of ['', task.followUp, undefined]) {
    const input = JSON.stringify({ ...task, followUp })
    expect(JSON.stringify(readTask(input))).toBe(input)
  }
  for (const clock of [true, null, {}, { afternoon: [] }, { afternoon: [''] }, { afternoon: ['morning'] },
    { afternoon: ['早班换班'] }, { afternoon: ['12:00'] }, { ...task.clock, start: 0 }]) {
    expect(() => readTask(JSON.stringify({ ...task, clock }))).toThrow()
  }
  for (const patch of [{ section: undefined }, { section: false }, { target: undefined }, { value: 9 }, { samples: [1, 2] },
    { items: [] }, { metric: {} }, { intent: 'number' }, { intent: 'text' }, { intent: 'checklist' }]) {
    expect(() => readTask(JSON.stringify({ ...task, ...patch }))).toThrow()
  }
  for (const { sheet } of bindery.values()) {expect(parseViewProgram(sheet, 'rich')?.capability).toBe('rich')}
})

function replaceAt<T, U>(items: Array<T>, index: number, next: U) {
  return items.map((item, i) => i === index ? next : item)
}

function field(key: string, label: string, path: Array<string> = []): Entry {
  return { key, label, path, row: 'r', value: '早班 08:00–09:00', kind: 'text', editable: true }
}
const period = (label: string) => clockFields([], [field('x', label)], aliases)[0].period

test('only explicit intervals on one side of noon count, with 12 PM at the boundary', () => {
  for (const dash of ['-', '‐', '‑', '‒', '–', '—', '―', '−', '～', '〜', '至', '到', 'to']) {
    expect(period(`时段：05：00 ${dash} 12:00`)).toBe('morning')
    expect(period(`12:00 ${dash} 18:30`)).toBe('afternoon')
  }
  for (const label of ['5:30–8:00', '5 AM - 12 PM', '9am–10:45am', 'AM 9:30–AM 11:30', '早班', 'MORNING shift']) {
    expect(period(label)).toBe('morning')
  }
  for (const label of ['12:00 PM – 6:30 PM', '1 p.m. to 2:30 p.m.', '晚班', 'Afternoon']) {
    expect(period(label)).toBe('afternoon')
  }
  for (const label of ['04:59-09:00', '12:00-18:31', '08:15–08:15', '11:30–12:01', '23:00–07:00', '08:00-次日09:00',
    '10:15-09:00', '08:60–10:00', '100:00–11:00', '09:00-11:001', '9:00—10:00—11', '08:30–09:30 (+1)',
    '8-10', '8–10 AM', '1:00–3:00 PM', '9 AM-11:00',
    '0 AM–10 AM', '12 AM–7 AM', '13 PM–4 PM', '11 AM–1 PM', '早班 9:00', '早班 9:00–13:00', '晚班 10:00–11:00',
    '早班 晚班', '09:00–10:00 / 10:00–11:00', '08:30–09:30 12:30–13:30', 'tomorning', '交接摘要']) {
    expect([label, period(label)]).toEqual([label, 'unclear'])
  }
})

const areas: Array<Area> = [
  { key: 'p', kind: 'tab', label: '14:30–16:00', parents: [], list: 't' },
  { key: 'm', kind: 'tab', label: '早班', parents: [], list: 't' },
  { key: 'h', kind: 'heading', label: '09:10–10:20', parents: ['m'] },
  { key: 'i', kind: 'item', label: '工序', parents: ['m', 'h'] },
]
const entries = [field('x', '交接摘要'), field('a', '封面工序', ['p']), field('b', '材料预算', ['m']),
  { ...field('c', '批次', ['m']), kind: 'number' }, { ...field('d', '签名', ['m']), editable: false },
  { ...field('e', '装订工序', ['m', 'h', 'i']), kind: 'textarea' }, field('f', '8 AM – 9 AM', ['m'])]

test('document order among clear text fields wins over clock order, values and labels on unavailable fields', () => {
  const expected = { key: 'e', candidates: ['e', 'f'], owner: 'h' }
  expect(clockPlan(areas, entries, aliases)).toEqual(expected)
  const slots = [field('a', '12:15–14:00'), field('b', '9:30–10:45'), field('c', '6:00–7:00')]
  expect(clockPlan([], slots, aliases)).toEqual({ key: 'b', candidates: ['b', 'c'], owner: 'inline' })
  expect(() => sectionPlan([], slots, aliases.morning)).toThrow('no-section-field')
  expect(() => clockPlan(areas, entries.slice(0, 5), aliases)).toThrow('no-morning-field')
  expect(() => clockPlan(areas, [...entries, field('dup', '装订工序')], aliases)).toThrow('section-label')
  for (const label of ['晚班', '13:10–15:20', '早班 06:00–07:00', '09:45', '费用', '制版费（元）', 'Printing cost']) {
    expect(() => clockPlan(areas, [field('bad', label, ['m', 'h'])], aliases)).toThrow('no-morning-field')
  }
})

function schedule(inputs = entries): Section {
  const plan = clockPlan(areas, inputs, aliases)
  const { kind, label, value } = inputs[5]
  return { areas, entries: inputs, pick: { ...plan, index: 4, kind, label, value }, visits: [
    { active: ['p'], visible: ['x', 'a'] }, { tap: 'm', active: ['m'], visible: ['x', 'b', 'c', 'd', 'e', 'f'] },
  ] }
}
const reply = '早班照旧。14:30–16:00 清点封面。'
const action = (text: string) => ({ apply: [{ text, ready: true }], undo: 0 })
const proposal = action('封面工序：清点封面')

test('a visible proposal must identify exactly one afternoon text field, by the same rules as morning', () => {
  const review = clockReview(schedule(), aliases, reply, proposal)
  expect(review.proposal).toEqual({ key: 'a', kind: 'text', label: '封面工序', value: entries[1].value,
    suggested: '清点封面', period: 'afternoon' })
  for (const label of ['晚班', '1 PM – 2 PM', '14:00-15:00']) {
    const inline = replaceAt(entries, 1, field('a', label))
    expect(clockReview(schedule(inline), aliases, reply, action(`${label}：备料`)).proposal?.key).toBe('a')
    for (const kind of ['heading', 'group', 'item', 'tab'] as const) {
      const section = { ...schedule(), areas: replaceAt(areas, 0, { ...areas[0], label, kind }) }
      expect(clockReview(section, aliases, reply, proposal).proposal?.key).toBe('a')
    }
  }
  for (const text of ['装订工序：备料', '8 AM – 9 AM：备料', '交接摘要：晚班', '晚班：备料', '封面工序：',
    `封面工序：${entries[1].value}`, '封面工序：备料\n装订工序：裁纸', '封面工序：备料；装订工序：裁纸']) {
    expect(() => clockReview(schedule(), aliases, reply, action(text))).toThrow()
  }
  for (const bad of [{ ...proposal, undo: 1 }, { apply: [...proposal.apply, ...proposal.apply], undo: 0 },
    { apply: [{ ...proposal.apply[0], ready: false }], undo: 0 }]) {
    expect(() => clockReview(schedule(), aliases, reply, bad)).toThrow()
  }
  for (const patch of [{ editable: false }, { kind: 'number' }, { label: '费用' }, { label: '早班' }, { label: '15:30–18:00' }]) {
    const entry = { ...entries[1], ...patch }
    expect(() => clockReview(schedule(replaceAt(entries, 1, entry)), aliases, reply, action(`${entry.label}：备料`))).toThrow('clock-target')
  }
  expect(() => clockReview(schedule([...entries, field('dup', '封面工序')]), aliases, reply, proposal)).toThrow('clock-proposal')
})

function checkpoints(actions = proposal) {
  return ['answer', 'edited', 'preview', 'answer', 'history'].map((phase, i) => {
    const section = schedule(i ? replaceAt(entries, 5, { ...entries[5], value }) : entries)
    const clock: ClockEvidence = { fields: clockFields(areas, section.entries, aliases) }
    if (i >= 3) {
      clock.actions = actions
      clock.review = clockReview(section, aliases, reply, actions)
    }
    return { phase, section, clock, replies: i >= 3 ? ['交接', reply] : ['交接'] }
  })
}

test('prose needs independent review, not a guessed semantic verdict or a mandatory action', () => {
  const points = checkpoints({ apply: [], undo: 0 })
  verifyClock(points, aliases, value, true)
  expect(points[3].clock.review).toMatchObject({ reply, semanticReview: 'required', proposal: null,
    ranges: [{ span: '14:30–16:00', period: 'afternoon', start: 870, end: 960 }] })
  const other = clockReview(schedule(), aliases, '请另核对。', { apply: [], undo: 0 })
  expect(other.semanticReview).toBe('required')
  expect(other.ranges).toEqual([])
  const preview = [...points.slice(0, 3), { ...points[0], phase: 'history' }]
  verifyClock(preview, aliases, value, false)
})

test('all panels, original and untouched values and action evidence must survive follow-up and history', () => {
  verifyClock(checkpoints(), aliases, value, true)
  for (const i of [3, 4]) {
    for (const index of [0, 1, 5, 6]) {
      const points = checkpoints()
      const section = points[i].section
      section.entries = replaceAt(section.entries, index, { ...section.entries[index], value: '被动修改' })
      expect(() => verifyClock(points, aliases, value, true)).toThrow('section-drift')
    }
    const points = checkpoints()
    const point = points[i]
    for (const patch of [{ clock: undefined }, { section: undefined }, { replies: ['交接'] },
      { section: { ...point.section, visits: point.section.visits.slice(1) } },
      { section: { ...point.section, visits: point.section.visits.map(visit => ({ ...visit, active: [] })) } },
      ...[{ fields: [] }, { review: undefined }, { actions: undefined }, { actions: { apply: [], undo: 0 } }].map(change =>
        ({ clock: { ...point.clock, ...change } }))]) {
      expect(() => verifyClock(replaceAt(points, i, { ...point, ...patch }), aliases, value, true)).toThrow()
    }
  }
  const reopened = checkpoints(action('封面工序：其他工序'))[4]
  expect(() => verifyClock(replaceAt(checkpoints(), 4, reopened), aliases, value, true)).toThrow('clock-history')
  expect(() => verifyClock(checkpoints().slice(1), aliases, value, true)).toThrow('clock-points')
})
