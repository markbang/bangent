import type { Locator } from '@playwright/test'
import { validatePeriods } from './clock'
import { object, requireThat } from './text'

export type Metric = {
  unit: string
  aliases?: Array<string>
  values: [number, number]
  boundary?: number
  base?: number
  absolute?: Array<string>
  delta?: Array<string>
}

export type CodeIntent = 'code' | 'openui-code'
export const isCodeIntent = (intent: unknown): intent is CodeIntent => intent === 'code' || intent === 'openui-code'

type Task = {
  intent: 'text' | CodeIntent | 'plan' | 'number' | 'edit' | 'checklist'
  prompt: string
  target?: Array<string>
  section?: true
  clock?: { afternoon: Array<string> }
  value?: number | string
  samples?: [number, number]
  metric?: Metric
  items?: Array<string>
  followUp?: string
}

const text = (value: unknown): value is string => typeof value === 'string' && !!value && value.trim() === value
const ordinary = (value: unknown) => text(value) && !/^[!/]|\r/.test(value)

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)

function validateMetric(goal: unknown) {
  requireThat(object(goal) && Object.keys(goal).every(k => ['unit', 'aliases', 'values', 'base', 'boundary', 'absolute', 'delta'].includes(k)), 'metric')
  const { values, unit, aliases, base, boundary, absolute, delta } = goal
  requireThat(Array.isArray(values) && values.length === 2 && values.every(finite) && values[0] < values[1] &&
    (boundary === undefined || (finite(boundary) && values[0] < boundary && boundary < values[1])) &&
    (base === undefined ? absolute === undefined && delta === undefined : finite(base) && base > 0), 'metric-values')
  requireThat(text(unit) && [aliases, absolute, delta].every(list => list === undefined ||
    (Array.isArray(list) && list.length > 0 && list.every(text))), 'metric-units')
}

function validate(task: unknown): asserts task is Task {
  requireThat(object(task) && ordinary(task.prompt), 'task')
  const { intent, target, value, items, followUp, samples } = task
  const keys = ['intent', 'prompt']
  if (intent === 'number' || intent === 'edit' || intent === 'checklist') {
    keys.push('target', 'followUp')
    requireThat(target === undefined || (Array.isArray(target) && !!target.length && target.every(text)), 'target')
    requireThat(followUp === undefined || followUp === '' || ordinary(followUp), 'follow-up')
    if (intent === 'checklist') {
      keys.push('items')
      requireThat(items === undefined || (Array.isArray(items) && items.length === 3 && new Set(items).size === 3 &&
        items.every(item => text(item) && item.length <= 160 && !/[\r\n]/.test(item))), 'items')
    } else if (intent === 'edit' && task.section !== undefined) {
      keys.push('section', 'value')
      requireThat(task.section === true && Array.isArray(target) && text(value), 'section')
      if (task.clock !== undefined) {
        keys.push('clock')
        requireThat(object(task.clock) && Object.keys(task.clock).length === 1 && Array.isArray(task.clock.afternoon) &&
          !!task.clock.afternoon.length && task.clock.afternoon.every(text) && target.every(text), 'clock')
        validatePeriods({ morning: target, afternoon: task.clock.afternoon })
      }
    } else if (intent === 'number' && task.metric !== undefined) {
      keys.push('metric')
      validateMetric(task.metric)
    } else if (intent === 'number' && samples !== undefined) {
      keys.push('samples')
      requireThat(Array.isArray(samples) && samples.length === 2 && samples.every(Number.isFinite) && samples[0] !== samples[1], 'samples')
    } else {
      keys.push('value')
      requireThat(Number.isFinite(value) || (intent === 'number' ? value === undefined : text(value)), 'value')
    }
  } else {requireThat(intent === 'text' || isCodeIntent(intent) || intent === 'plan', 'intent')}
  requireThat(Object.keys(task).every(key => keys.includes(key)), 'task-keys')
}

export function readTask(source: string) {
  const task: unknown = JSON.parse(source)
  validate(task)
  return task
}

// UI SDK pairs each choice button with an inaccessible native form input. Frames verify the pair before accepting it.
export const choiceMirror = ':is(button[role=checkbox] + input[type=checkbox], button[role=radio] + input[type=radio])[aria-hidden=true][tabindex="-1"]'
export const fields = (sheet: Locator) => sheet.locator(`input:not([type=hidden]):not(${choiceMirror}), textarea, select, [role=checkbox], [role=radiogroup]`).filter({ visible: true })

export function controls(sheet: Locator) {
  return fields(sheet).evaluateAll(nodes => nodes.map((el, index) => {
    const group = el.closest('fieldset')?.querySelector('legend')?.innerText
    const native = [...document.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input,textarea,select')].find(node => node === el)
    const label = el.getAttribute('aria-label') ?? document.getElementById(el.getAttribute('aria-labelledby') ?? '')?.textContent ??
      native?.labels?.[0]?.innerText ?? el.textContent ?? ''
    const radios = [...el.querySelectorAll('[role=radio]')]
    const value = native?.value ?? radios.find(r => r.getAttribute('aria-checked') === 'true')?.textContent ?? el.getAttribute('aria-checked') ?? ''
    const options = el.tagName === 'SELECT' ? [...el.querySelectorAll('option')].map(option => option.label) : radios.map(r => r.textContent ?? '')
    const { x, y, width, height } = el.getBoundingClientRect()
    const unusable = el.matches(':invalid,[readonly],[aria-readonly=true],[aria-invalid=true]') || !!el.closest('[inert],[aria-disabled=true]') ||
      !!el.querySelector('option:is(:disabled,[hidden]), [role=radio]:is(:disabled,[aria-disabled=true])') ||
      radios.some(node => !node.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
    return { index, label: label.trim(), group, value, options, kind: el.getAttribute('role') ?? native?.type ?? '',
      disabled: el.matches(':disabled,[aria-disabled=true]'), x, y, width, height, min: el.getAttribute('min'), max: el.getAttribute('max'),
      step: el.getAttribute('step'), readout: el.getAttribute('aria-valuetext'),
      unavailable: unusable || undefined }
  }))
}

export type Field = Awaited<ReturnType<typeof controls>>[number]
type Value = string | number | boolean | Array<{ text: string; checked: boolean }>
export type Change = { label: string; value: Value }

function option(field: Field, task: Pick<Task, 'value'>) {
  const choices = field.options.filter(o => o !== field.value && (typeof task.value === 'string' ? o === task.value :
    o.match(/[-+]?\d+(?:\.\d+)?/g)?.some(n => task.value === undefined || Number(n) === task.value)))
  if (task.value !== undefined && choices.length > 1) {return}
  return choices[0]
}

function targeted(field: Field, alternatives?: Array<string>) {
  return !alternatives || alternatives.some(t => [field.label, field.value].some(s => s.toLowerCase().includes(t.toLowerCase())))
}

// A choice may include units, but must represent just one unambiguous quantity.
export function quantity(value: string) {
  const match = /^[^\d.,+−-]*([+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)[^\d.,+−-]*$/.exec(value)
  return match ? Number(match[1]) : undefined
}

export type Sample = { index: number; value: number; display: string }

export function samplePlan(before: Array<Field>, samples: [number, number], target?: Array<string>): [Sample, Sample] {
  const candidates = before.filter(f => !f.group && targeted(f, target) && (f.kind === 'range' || f.kind === 'number' ||
    f.options.some(o => quantity(o) !== undefined)))
  requireThat(candidates.length === 1, candidates.length ? 'ambiguous-target' : 'no-labelled-target')
  const [field] = candidates
  const initial = quantity(field.value)
  requireThat(!!field.label && !field.disabled && !field.unavailable && Number.isFinite(initial) &&
    before.filter(f => f.label === field.label).length === 1, 'sample-field')
  function resolve(value: number) {
    const choices = field.options.filter(o => quantity(o) === value)
    requireThat(!field.options.length || choices.length === 1, 'choice')
    requireThat((field.min === null || value >= Number(field.min)) && (field.max === null || value <= Number(field.max)), 'sample-bounds')
    return { index: field.index, value, display: choices[0] ?? (initial === value ? field.value : String(value)) }
  }
  const a = resolve(samples[0]), b = resolve(samples[1])
  return field.value === b.display ? [b, a] : [a, b]
}

function choose(all: Array<Field>, task: Task) {
  const candidates = all.filter(field => {
    if (field.disabled || field.group) {return false}
    if (task.intent === 'checklist') {return field.kind === 'checkbox'}
    if (field.options.length) {return !!option(field, task)}
    if (task.intent === 'number' || typeof task.value === 'number') {return ['number', 'range'].includes(field.kind)}
    return ['text', 'textarea', 'date'].includes(field.kind)
  })
  const alternatives = task.target
  if (!alternatives) {return candidates[0]}
  const matches = candidates.filter(f => targeted(f, alternatives))
  requireThat(matches.length <= 1, 'ambiguous-target')
  return matches[0]
}

async function collection(sheet: Locator, items: Array<string>) {
  const group = sheet.locator('fieldset:visible')
  const rows = group.getByRole('textbox')
  const checks = group.getByRole('checkbox')
  requireThat(await group.count() === 1 && await rows.count() === 1 && await rows.inputValue() === '', 'blank-list')
  const label = await group.locator('legend').innerText()
  for (const [index, item] of items.entries()) {
    if (index) {await rows.nth(index - 1).press('Enter')}
    await rows.nth(index).fill(item)
  }
  await checks.nth(2).tap()
  requireThat(await checks.nth(2).isChecked() && await rows.nth(1).inputValue() === items[1], 'checked-row')
  await group.getByRole('button', { name: '删除第 2 项', exact: true }).tap()
  requireThat(await rows.count() === 2 && await rows.first().inputValue() === items[0] && await rows.last().inputValue() === items[2] &&
    !await checks.first().isChecked() && await checks.last().isChecked(), 'retained-rows')
  return { label, value: [{ text: items[0], checked: false }, { text: items[2], checked: true }] }
}

export async function edit(sheet: Locator, task: Task, selected?: Pick<Field, 'index' | 'label' | 'kind' | 'value'>): Promise<Change> {
  if (task.items) {return collection(sheet, task.items)}
  let before = await controls(sheet)
  if (task.section) {
    requireThat(!!selected, 'missing-section')
    const field = before[selected.index]
    requireThat(!!field && field.label === selected.label && field.kind === selected.kind && field.value === selected.value &&
      field.value !== task.value && !field.disabled && !field.unavailable && !field.group, 'section-field')
    await fields(sheet).nth(field.index).tap({ trial: true })
    return applyEdit(sheet, task, before, field)
  }
  let field = choose(before, task)
  if (!field) {
    for (const tab of await sheet.getByRole('tab').all()) {
      if (await tab.getAttribute('aria-selected') === 'true') {continue}
      await tab.tap()
      before = await controls(sheet)
      field = choose(before, task)
      if (field) {break}
    }
  }
  requireThat(!!field && !!field.label, 'no-labelled-target')
  return applyEdit(sheet, task, before, field)
}

export async function editSample(sheet: Locator, previous: Array<Field>, sample: Sample): Promise<Change> {
  const before = await controls(sheet)
  const { index, value, display } = sample
  const field = before[index]
  requireThat(before.length === previous.length && before.every((f, i) => f.label === previous[i].label && f.kind === previous[i].kind &&
    f.value === previous[i].value) && !!field && !field.disabled && !field.unavailable, 'sample-drift')
  return applyEdit(sheet, { value: field.options.length ? display : value }, before, field, 'business' in sample)
}

// On dense scales use the browser's page increments, then correct from the actual reading.
async function coarseRange(control: Locator, field: Field, target: number, step: number) {
  const start = Number(field.value)
  if (Math.abs(target - start) <= 200 * step) {return start}
  const min = Number(field.min), max = Number(field.max)
  requireThat((max - min) / step <= 10_001, 'metric-ticks')
  if (target === min || target === max) {await control.press(target === min ? 'Home' : 'End')}
  else {
    const direction = Math.sign(target - start)
    for (let i = 0; i < 12; i++) {
      await control.press(direction > 0 ? 'PageUp' : 'PageDown')
      if ((target - Number(await control.inputValue())) * direction <= 200 * step) {break}
    }
  }
  return Number(await control.inputValue())
}

async function applyEdit(sheet: Locator, task: Pick<Task, 'value'>, before: Array<Field>, field: Field, metric = false): Promise<Change> {
  const { kind, index, value: initial, label } = field
  const control = fields(sheet).nth(index)
  let value: Value
  if (kind === 'checkbox') {
    value = initial === 'false'
    await control.tap()
  } else if (field.options.length) {
    const choice = option(field, task)
    requireThat(!!choice, 'choice')
    value = choice
    if (kind === 'radiogroup') {await control.getByRole('radio', { name: choice, exact: true }).tap()}
    else {await control.selectOption({ label: choice })}
  } else if (kind === 'range' || kind === 'number') {
    const step = Number(field.step ?? 1)
    const start = Number(initial)
    const next = field.max !== null && start + step > Number(field.max) ? start - step : start + step
    value = Number(task.value ?? Number(next.toPrecision(12)))
    if (kind === 'range') {
      const current = metric ? await coarseRange(control, field, value, step) : start
      const steps = Math.round((value - current) / step)
      requireThat(Math.abs(steps) <= (metric ? 1001 : 200) && Math.abs(current + steps * step - value) < 1e-8, 'range-target')
      for (let i = 0; i < Math.abs(steps); i++) {await control.press(steps > 0 ? 'ArrowRight' : 'ArrowLeft')}
    } else {await control.fill(String(value))}
  } else {
    requireThat(typeof task.value === 'string', 'text-value')
    value = task.value
    await control.fill(value)
  }
  const after = await controls(sheet)
  requireThat(String(value) !== initial && after[index]?.value === String(value) && after.length === before.length &&
    before.every((f, i) => f.label === after[i].label && (i === index || f.value === after[i].value)), 'one-change')
  return { label, value }
}

export function verifyPreview(change: Change, preview: string) {
  const { label, value } = change
  if (Array.isArray(value)) {
    const [heading, ...rows] = preview.split('\n')
    requireThat(heading.replace(/[:：]$/, '') === label && Bun.deepEquals(rows, value.map(row => `${row.checked ? '☑' : '☐'} ${row.text}`)), 'list-preview')
  } else {requireThat(preview === `${label}：${value}`, 'field-preview')}
}
