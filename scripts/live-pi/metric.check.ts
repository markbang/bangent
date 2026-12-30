import { expect, test } from 'bun:test'
import { readTask } from './browser-actions'
import type { Field, Metric } from './browser-actions'
import { verifyMaterial } from './browser-frames'
import { metricPlan } from './metric'
import { linkage } from './metric-media'
import type { Medium } from './metric-media'

const scale: Field = { index: 0, label: '追加底片', kind: 'range', options: [], min: '0', max: '4', step: '1', value: '0',
  readout: '0 帧', group: undefined, unavailable: undefined, disabled: false, x: 10, y: 40, width: 250, height: 48 }
const goal: Metric = { unit: '帧', values: [9, 13], base: 9 }
const lens: Metric = { unit: '毫米', aliases: ['mm'], values: [32, 54], boundary: 40 }
const choice: Field = { ...scale, kind: 'radiogroup', label: '镜头焦距', options: ['24 mm', '40 mm', '64 mm'],
  min: null, max: null, step: null, readout: null, value: '40 mm' }

const parse = (metric: unknown, extra = {}) => readTask(JSON.stringify({ intent: 'number', prompt: '看底片。', metric, ...extra }))

test('measurement instructions are separate from literal samples, value and text intents', () => {
  expect(parse(goal).metric).toEqual(goal)
  expect(parse(lens).metric).toEqual(lens)
  for (const bad of [null, {}, { ...goal, extra: 1 }, { ...goal, unit: '' }, { ...goal, aliases: [3] }, { ...goal, base: -1 },
    { ...lens, values: [43] }, { ...lens, values: [30, 30] }, { ...lens, boundary: 32 }, { ...lens, delta: ['更多'] }]) {
    expect(() => parse(bad)).toThrow()
  }
  for (const extra of [{ value: 4 }, { samples: [4, 5] }, { intent: 'edit', value: 'x' }]) {expect(() => parse(goal, extra)).toThrow()}
})

test('infer offsets only from unique feasible states or explicit semantic aliases; keep actual displays and reverse order', () => {
  const [a, b] = metricPlan([scale], goal)
  expect(a).toEqual({ index: 0, value: 0, display: '0', offset: 9, unit: '帧', business: 9 })
  expect(b).toEqual({ ...a, value: 4, display: '4', business: 13 })
  const absolute = { ...scale, min: '9', max: '15', value: '13', readout: '13 帧', label: '底片总计' }
  expect(metricPlan([absolute], goal).map(p => [p.value, p.offset])).toEqual([[13, 0], [9, 0]])
  const both = { ...scale, max: '15' }
  expect(() => metricPlan([both], goal)).toThrow('ambiguous-metric')
  expect(() => metricPlan([both], { ...goal, absolute: ['底片'], delta: ['追加'] })).toThrow('metric-mode')
  expect(metricPlan([both], { ...goal, delta: ['追加'] })).toEqual([a, b])
  expect(() => metricPlan([scale], { ...goal, absolute: ['底片'] })).toThrow('metric-domain')
})

test('use nearest legal stops strictly on opposite sides, with no assumed scale or literal option', () => {
  for (const kind of ['radiogroup', 'select-one']) {
    const points = metricPlan([{ ...choice, kind }], lens)
    expect(points.map(p => p.display)).toEqual(['24 mm', '64 mm'])
  }
  const range = { ...scale, max: '72', step: '8', readout: '0 毫米' }
  expect(metricPlan([range], { ...lens, values: [39, 41] }).map(p => p.value)).toEqual([32, 48])
  expect(metricPlan([range], { ...lens, values: [12, 60] }).map(p => p.value)).toEqual([8, 64])
  expect(() => metricPlan([range], { unit: '毫米', values: [24, 57] })).toThrow('metric-domain')
  expect(() => metricPlan([{ ...range, max: '40' }], lens)).toThrow('metric-domain')
  const input = { ...range, kind: 'number', label: '曝光（秒）', readout: null, min: null, max: null, step: 'any' }
  expect(metricPlan([input], { unit: '秒', values: [0.1, 0.25] }).map(p => p.display)).toEqual(['0.1', '0.25'])
  expect(metricPlan([{ ...range, step: '0.1' }], { unit: '毫米', values: [0.3, 0.7] }).map(p => p.value)).toEqual([0.3, 0.7])
})

test('fail closed on ambiguous labels, unusable fields, invalid scales, wrong units and duplicate quantities', () => {
  const more = { ...scale, index: 1, label: '补拍' }
  expect(() => metricPlan([scale, more], goal)).toThrow('ambiguous-target')
  expect(metricPlan([scale, more], goal, ['补拍'])[0].index).toBe(1)
  expect(() => metricPlan([scale], goal, ['0'])).toThrow('no-labelled-target')
  for (const bad of [{ disabled: true }, { unavailable: true as const }, { width: 0 }, { group: '分组' }, { min: '1' }, { step: '0' },
    { readout: '1 帧' }, { readout: '0 张' }, { readout: '0' }, { min: 'bad' }, { step: 'bad' }]) {
    expect(() => metricPlan([{ ...scale, ...bad }], goal)).toThrow()
  }
  expect(() => metricPlan([choice], { ...lens, aliases: ['m'] })).toThrow('no-labelled-target')
  for (const bad of ['24 毫米', '30 km', '20–30 mm', '次档', '55']) {
    expect(() => metricPlan([{ ...choice, options: [...choice.options, bad] }], lens)).toThrow()
  }
})

test('an invisible native picker needs a matching painted value and a real hit target', () => {
  const frame = { dark: false, background: 'rgb(241, 243, 247)', surface: 'rgb(254, 254, 255)', mirrors: [] }
  const picker = { display: '40 mm', selected: '40 mm', value: '40 mm', painted: true, interactive: true }
  verifyMaterial({ ...frame, targets: [{ picker, fill: frame.surface }] })
  for (const drift of [{ display: '24 mm' }, { value: '64 mm' }, { selected: '24 mm' }, { painted: false }, { interactive: false }]) {
    expect(() => verifyMaterial({ ...frame, targets: [{ picker: { ...picker, ...drift }, fill: frame.surface }] })).toThrow('frame-picker')
  }
})

const table = (text: string): Medium => ({ kind: 'table', label: '面积', rows: [['底片', '面积'], ['方形', text]], geometry: [], firstDataColumn: 1 })
const graph = (n: number, width: number): Medium => ({ kind: 'chart', label: '焦距', rows: [['试拍', '', String(n)]],
  geometry: [['rect', `width=${width}`]], firstDataColumn: 2 })

test('a real table OR a chart with both changed data and changed marks, never the chart key or SVG alone', () => {
  const a = table('1,000 cm²'), b = table('1,250 cm²'), c = graph(20, 40), d = graph(30, 60)
  expect(linkage([a], [b])).toEqual({ tables: [0], charts: [] })
  expect(linkage([c], [d])).toEqual({ tables: [], charts: [0] })
  expect(linkage([c, a], [graph(30, 40), b])).toEqual({ tables: [1], charts: [] })
  expect(linkage([a, c], [b, d])).toEqual({ tables: [0], charts: [1] })
  for (const unchanged of [c, graph(30, 40), graph(20, 60), graph(30, 40.0000000001), { ...d, geometry: [] }]) {
    expect(() => linkage([c], [unchanged])).toThrow('metric-static')
  }
  expect(() => linkage([a], [table('1000.00 cm²')])).toThrow('metric-static')
  expect(() => linkage([table('哑面')], [table('亮面')])).toThrow('metric-static')
  expect(() => linkage([c, a], [d])).toThrow('metric-structure')
  expect(() => linkage([a], [{ ...b, rows: [b.rows[0]] }])).toThrow('metric-structure')
  expect(() => linkage([], [])).toThrow('metric-structure')
})
