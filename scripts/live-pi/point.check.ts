import { expect, test } from 'bun:test'
import { clockFields, clockPlan, signals } from './clock'
import { clockReview, verifyClock } from './clock-evidence'
import type { ClockEvidence } from './clock-evidence'
import type { Area, Entry, Section } from './section'

const aliases = { morning: ['早班', 'Morning'], afternoon: ['晚班', 'Afternoon'] }
const entry = (key: string, label: string, path: Array<string> = []): Entry =>
  ({ key, label, path, row: 's', value: '点清纸张', kind: 'text', editable: true })

function period(label: string, ...parents: Array<string>) {
  const areas: Array<Area> = parents.map((title, i) => ({ key: String(i), label: title, kind: 'heading', parents: [] }))
  return clockFields(areas, [entry('x', label, areas.map(area => area.key))], aliases)[0].period
}

test('complete points in visible periods use the full window, within every enclosing interval', () => {
  for (const parent of ['早班', '05:00–12:00', 'Morning 5 AM–12 PM']) {
    for (const label of ['05:00', '校样 09：45', '11:59', '5 AM', 'a.m. 11:59']) {
      expect([parent, label, period(label, parent)]).toEqual([parent, label, 'morning'])
    }
    for (const label of ['04:59', '12:00', '12 PM', '13:15', '晚班 09:00']) {
      expect([parent, label, period(label, parent)]).toEqual([parent, label, 'unclear'])
    }
  }
  for (const parent of ['晚班', '12:00–18:30', 'Afternoon 12 PM–6:30 PM']) {
    for (const label of ['12:00', '12:59', '18:30', '12 PM', 'PM 1', '6:30 p.m. 打包']) {
      expect([parent, label, period(label, parent)]).toEqual([parent, label, 'afternoon'])
    }
    for (const label of ['11:59', '12 AM', '18:31', '早班 14:00']) {
      expect([parent, label, period(label, parent)]).toEqual([parent, label, 'unclear'])
    }
  }
  for (const label of ['09:10', '09:45', '10:20']) {
    expect(period(label, '早班 08:00–11:00', '09:10–10:20')).toBe('morning')
  }
  expect(period('09:09', '早班 08:00–11:00', '09:10–10:20')).toBe('unclear')
  expect(period('10:21', '早班 08:00–11:00', '09:10–10:20')).toBe('unclear')
  expect(period('15:15', '晚班 15:00–16:00', '14:00–17:00')).toBe('unclear')
  expect(signals('09:45 核对', aliases)).toMatchObject({ incomplete: false, points: [{ span: '09:45', minute: 585 }] })
  expect(signals('09:45–', aliases).incomplete).toBe(true)
  expect(signals('至 9 AM', aliases).incomplete).toBe(true)
  expect(period('09:00 tooling')).toBe('morning')
  expect(period('Photo 15:30')).toBe('afternoon')
})

test('flat points have smaller closed windows, even with a neutral heading', () => {
  for (const label of ['05:00', '5 AM', '校样 09:45', '11:00', '11 a.m.']) {
    expect([label, period(label)]).toEqual([label, 'morning'])
  }
  for (const label of ['13:00', '1 pm', 'p.m. 3:25', '18:00', '6 PM 打包']) {
    expect([label, period(label, '工序')]).toEqual([label, 'afternoon'])
  }
  for (const label of ['04:59', '11:01', '11:59 AM', '12 PM', '12:00', '12:59', '18:01', '18:30', '1:15', '9:00', '02:30']) {
    expect([label, period(label), period(label, '工序')]).toEqual([label, 'unclear', 'unclear'])
  }
})

test('partial, overnight, conflicting and multi-valued clocks never inherit a usable period', () => {
  for (const label of ['09:00–', '—09:00', '09:00 至 待定', 'to 09:00', '09:00–10:', '9 am–', '至 AM 9', '09:00—10',
    '9:00', '9', '09:', '09:5', '09:60', '009:00', '09:000', '09:00:30', '09:00 (+1)', '次日 09:00', '9 AM next day',
    '9 AM–1 PM', '23:00–09:00', '08:00–次日09:00', 'AM 9 AM', '0 AM', '13 AM', '09:00 / 10:00', '09:00 9 AM',
    '09:00–10:00 / 09:15', '09:00 / 09:10–10:00', '09:00 / 10', '09:00 AM PM', '09:00.5', '9–', '–9',
    '09:00 次日', '翌日09:00', '09:00 next-day', '09:00 第二天']) {
    expect([label, period(label, '早班')]).toEqual([label, 'unclear'])
  }
  for (const parent of ['早班 08:00 至', '晚班', '09:00–13:00', '22:00–10:00', '早班 次日', '早班 13:00–16:00',
    '早班 09:30–10:00', '09:00 / 10:00', '早班 8–11 AM']) {
    expect([parent, period('09:15', parent)]).toEqual([parent, 'unclear'])
  }
})

const flat = [entry('fee', '08:00 材料预算'), { ...entry('qty', '08:15'), kind: 'number' },
  { ...entry('ro', '09:00'), editable: false }, entry('mid', '12:01'), { ...entry('pick', '10:30'), kind: 'textarea' },
  entry('also', '05:15'), entry('later', '13:00')]
const change = '核对纸样'
const reply = '早班不动，晚班改为打包纸样。'
const suggestion = (label: string) => ({ apply: [{ ready: true, text: `${label}：打包纸样` }], undo: 0 })

function survey(entries: Array<Entry>): Section {
  const plan = clockPlan([], entries, aliases)
  const index = entries.findIndex(item => item.key === plan.key)
  const { kind, label, value } = entries[index]
  return { entries, areas: [], visits: [{ active: [], visible: entries.map(item => item.key) }],
    pick: { ...plan, index, kind, label, value } }
}

test('visible group and list captions may supply the bounded point, never a second time', () => {
  const areas: Array<Area> = [
    { key: 'am', kind: 'group', label: '早班 09:00–12:00', parents: [] },
    { key: 'item', kind: 'item', label: '11:59', parents: ['am'] },
  ]
  const entries = [entry('fee', '费用', ['am', 'item']), entry('two', '10:00', ['am', 'item']),
    entry('pick', '打样', ['am', 'item'])]
  expect(clockPlan(areas, entries, aliases)).toEqual({ key: 'pick', owner: 'item', candidates: ['pick'] })
})

test('the same point inside a tab needs a visit showing the active panel and its field at once', () => {
  const areas: Array<Area> = [
    { key: 'p', kind: 'tab', label: '晚班', parents: [], list: 'shifts' },
    { key: 'm', kind: 'tab', label: '早班', parents: [], list: 'shifts' },
    { key: 'h', kind: 'heading', label: '09:10–10:20', parents: ['m'] },
  ]
  const entries = [entry('late', '18:30', ['p']), entry('early', '09:45', ['m', 'h'])]
  const visits = [{ active: ['p'], visible: ['late'] }, { tap: 'm', active: ['m'], visible: ['early'] }]
  const plan = clockPlan(areas, entries, aliases, visits)
  expect(plan.key).toBe('early')
  const { label, kind, value } = entries[1]
  const section = { areas, entries, visits, pick: { ...plan, index: 0, label, kind, value } }
  expect(clockReview(section, aliases, reply, suggestion('18:30')).proposal?.key).toBe('late')
  const crossed = [{ active: ['p'], visible: ['early'] }, { active: ['m'], visible: ['late'] }]
  for (const missing of [[], crossed]) {
    expect(() => clockPlan(areas, entries, aliases, missing)).toThrow('no-morning-field')
    expect(() => clockReview({ ...section, visits: missing }, aliases, reply, suggestion('18:30'))).toThrow('clock-target')
  }
})

test('a unique proposed point must match the period and bounds of its visible ancestors', () => {
  const candidates = [entry('seed', '早班'), entry('target', '14:30', ['outer', 'inner'])]
  function review(outer: string, inner: string, label: string) {
    const section = survey(candidates.map(item => item.key === 'target' ? { ...item, label } : item))
    section.areas = [{ key: 'outer', kind: 'group', label: outer, parents: [] },
      { key: 'inner', kind: 'item', label: inner, parents: ['outer'] }]
    return clockReview(section, aliases, reply, suggestion(label)).proposal
  }
  expect(review('晚班', '12:00–15:00', '12:30')?.key).toBe('target')
  expect(review('交接', '工序', '14:30')?.key).toBe('target')
  for (const [parent, range, label] of [['早班', '工序', '14:30'], ['晚班', '13:00–15:00', '15:01'],
    ['晚班', '工序', '11:59'], ['晚班', '工序', '14:30–'], ['晚班', '工序', '14:30 / 15:00'],
    ['工序', '交接', '12:30'], ['工序', '交接', '18:01']]) {
    expect(() => review(parent, range, label)).toThrow('clock-target')
  }
})

test('select the first clear editable point in document order, never apply or guess a proposal', () => {
  const section = survey(flat)
  expect(section.pick).toMatchObject({ key: 'pick', candidates: ['pick', 'also'], owner: 'inline', index: 4 })
  expect(clockReview(section, aliases, reply, suggestion('13:00')).proposal).toMatchObject({ key: 'later',
    value: '点清纸张', suggested: '打包纸样', period: 'afternoon' })
  for (const label of ['05:15', '10:30', '12:01']) {
    expect(() => clockReview(section, aliases, reply, suggestion(label))).toThrow('clock-target')
  }
  for (const patch of [{ kind: 'number' }, { editable: false }, { label: '13:00 费用' }]) {
    const alternate = survey(flat.map(item => item.key === 'later' ? { ...item, ...patch } : item))
    expect(() => clockReview(alternate, aliases, reply, suggestion(patch.label ?? '13:00'))).toThrow('clock-target')
  }
  const repeated = survey([...flat, entry('dup', '13:00')])
  expect(() => clockReview(repeated, aliases, reply, suggestion('13:00'))).toThrow('clock-proposal')
  expect(() => survey([...flat, entry('dup', '10:30')])).toThrow('section-label')
})

test('edited, preview, follow-up and reopened point evidence keep the edit and every other value', () => {
  const points = ['answer', 'edited', 'preview', 'answer', 'history'].map((phase, i) => {
    const section = survey(flat.map(item => ({ ...item, value: i && item.key === 'pick' ? change : item.value })))
    const clock: ClockEvidence = { fields: clockFields([], section.entries, aliases) }
    if (i >= 3) {
      clock.actions = suggestion('13:00')
      clock.review = clockReview(section, aliases, reply, clock.actions)
    }
    return { phase, section, clock, replies: i >= 3 ? ['校样', reply] : ['校样'] }
  })
  verifyClock(points, aliases, change, true)
  for (const i of [1, 2, 3, 4]) {
    for (const index of flat.keys()) {
      const drift = structuredClone(points)
      drift[i].section.entries[index].value = '改动'
      expect(() => verifyClock(drift, aliases, change, true)).toThrow('section-drift')
    }
  }
})
