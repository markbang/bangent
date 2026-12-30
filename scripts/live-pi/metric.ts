import { quantity } from './browser-actions'
import type { Field, Metric, Sample } from './browser-actions'
import { requireThat } from './text'

export type Measurement = Sample & { business: number; offset: number; unit: string }

const normalize = (text: string) => text.normalize('NFKC').trim().toLowerCase()
const rounded = (n: number) => Number(n.toPrecision(14))
const matches = (label: string, aliases?: Array<string>) => aliases?.some(alias => normalize(label).includes(normalize(alias)))

// A single Latin unit must not turn e.g. a reading in km into metres.
function includesUnit(text: string, units: Array<string>) {
  const source = normalize(text)
  return units.some(unit => {
    for (let i = source.indexOf(unit); i >= 0; i = source.indexOf(unit, i + 1)) {
      if (!(/[a-z]$/.test(source.slice(0, i)) && /^[a-z]/.test(unit)) &&
        !(/[a-z]$/.test(unit) && /^[a-z]/.test(source.slice(i + unit.length)))) {return true}
    }
    return false
  })
}

function reading(text: string, units: Array<string>, labelled: boolean) {
  const value = quantity(text)
  const suffix = normalize(text).split(/[+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?/).at(-1)?.trim()
  requireThat(value !== undefined && Number.isFinite(value) && (suffix ? units.some(unit => suffix === unit ||
    (suffix.startsWith(unit) && includesUnit(suffix, [unit]))) : labelled || includesUnit(text, units)), 'metric-reading')
  return value
}

function domain(field: Field, units: Array<string>) {
  const labelled = includesUnit(field.label, units)
  const start = quantity(field.value)
  requireThat(start !== undefined && Number.isFinite(start), 'metric-initial')
  if (field.options.length) {
    const choices = field.options.map(display => ({ display, value: reading(display, units, labelled) }))
    requireThat(field.options.includes(field.value) && new Set(choices.map(o => o.value)).size === choices.length, 'metric-options')
    return () => choices
  }
  requireThat(field.kind === 'number' || field.kind === 'range', 'metric-kind')
  requireThat(field.readout === null ? labelled : reading(field.readout, units, labelled) === start, 'metric-readout')
  const min = Number(field.min ?? (field.kind === 'range' ? 0 : -Infinity))
  const max = Number(field.max ?? (field.kind === 'range' ? 100 : Infinity))
  const step = field.step === 'any' && field.kind === 'number' ? 0 : Number(field.step ?? 1)
  const origin = Number.isFinite(min) ? min : start
  const initial = (start - origin) / step
  requireThat(min < max && start >= min && start <= max && (step === 0 ? field.step === 'any' :
    Number.isFinite(step) && step > 0 && Math.abs(initial - Math.round(initial)) <= 1e-8), 'metric-range')
  return (target: number) => {
    const clamped = Math.min(max, Math.max(min, target))
    const tick = (clamped - origin) / step
    const stops = step ? [Math.floor(tick), Math.ceil(tick)].map(i => rounded(origin + i * step)) : [clamped]
    return stops.filter(n => Number.isFinite(n) && n >= min && n <= max).map(value =>
      ({ value, display: start === value ? field.value : String(value) }))
  }
}

export function metricPlan(fields: Array<Field>, goal: Metric, target?: Array<string>): [Measurement, Measurement] {
  const units = [goal.unit, ...goal.aliases ?? []].map(normalize)
  const candidates = fields.filter(field => !field.disabled && !field.unavailable && !field.group && !!field.label &&
    field.width > 0 && field.height > 0 && (!target || matches(field.label, target)) &&
    (['number', 'range'].includes(field.kind) || field.options.some(o => quantity(o) !== undefined)) &&
    [field.label, field.readout ?? '', ...field.options].some(text => includesUnit(text, units)))
  requireThat(candidates.length === 1, candidates.length ? 'ambiguous-target' : 'no-labelled-target')
  const [field] = candidates
  requireThat(fields.filter(f => f.label === field.label).length === 1, 'metric-label')
  const options = domain(field, units)
  const absolute = matches(field.label, goal.absolute), delta = matches(field.label, goal.delta)
  requireThat(!absolute || !delta, 'metric-mode')
  const offsets = goal.base === undefined || absolute ? [0] : delta ? [goal.base] : [0, goal.base]
  const plans: Array<[Measurement, Measurement]> = []
  for (const offset of offsets) {
    const [a, b] = goal.values.map((wanted, side) => {
      const distance = (p: Measurement) => rounded(Math.abs(p.business - wanted))
      const choices = options(rounded(wanted - offset)).map(({ value, display }) =>
        ({ index: field.index, value, display, offset, unit: goal.unit, business: rounded(value + offset) }))
      return choices.filter(p => goal.boundary === undefined ? p.business === wanted :
        side ? p.business > goal.boundary : p.business < goal.boundary)
        .sort((x, y) => distance(x) - distance(y) || (side ? y.value - x.value : x.value - y.value))[0]
    })
    if (a && b && a.value !== b.value) {plans.push(field.value === b.display ? [b, a] : [a, b])}
  }
  requireThat(plans.length === 1, plans.length ? 'ambiguous-metric' : 'metric-domain')
  return plans[0]
}
