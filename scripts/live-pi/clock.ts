import type { Area, Entry, Section } from './section'
import { requireThat } from './text'

export type Periods = { morning: Array<string>; afternoon: Array<string> }
type Period = keyof Periods | 'unclear'
const periods = ['morning', 'afternoon'] as const
const normalize = (text: string) => text.normalize('NFKC').toLowerCase()

function includes(label: string, term: string) {
  const word = normalize(term)
  for (let i = label.indexOf(word); i >= 0; i = label.indexOf(word, i + 1)) {
    if (/^[a-z]/.test(word) && /[a-z]/.test(label[i - 1] ?? '')) {continue}
    if (/[a-z]$/.test(word) && /[a-z]/.test(label[i + word.length] ?? '')) {continue}
    return true
  }
  return false
}

export function validatePeriods({ morning, afternoon }: Periods) {
  requireThat([...morning, ...afternoon].every(word => /\p{L}/u.test(word) && !/[\r\n]/.test(word)) &&
    !morning.some(a => afternoon.some(b => includes(normalize(a), b) || includes(normalize(b), a))), 'clock-aliases')
}

const marker = String.raw`([ap]\.?m\.?)(?![a-z])`
const time = String.raw`(?:(?<![a-z])${marker}\s*)?(\d{1,2})(?::(\d{2}))?(?:\s*${marker})?`
const join = String.raw`(?:[-‐‑‒–—―−~〜～]|至|到|(?<![a-z])to(?![a-z]))`
const interval = new RegExp(String.raw`(?<!\d|\d:)${time}\s*${join}\s*${time}(?!\d|:\d)`, 'g')
const single = new RegExp(String.raw`(?<!\d|\d:)${time}(?!\d|:\d)`, 'g')
const partial = new RegExp(String.raw`\d\s*(?::|[点點時时]|${marker})|${marker}\s*\d|^\s*\d{1,2}\s*$|[\d\0]\s*${join}|${join}\s*[\d\0]`)
const extra = new RegExp(String.raw`(?<![a-z])${marker}|\0\s*[./,、|;或]?\s*\d|\d\s*[/,、|;或]\s*\0`)

function minutes(prefix: string | undefined, hour: string, minute: string | undefined, suffix: string | undefined) {
  const h = Number(hour), m = Number(minute ?? 0), meridiem = prefix ?? suffix
  if (m >= 60 || (prefix && suffix)) {return Number.NaN}
  if (!meridiem) {return minute && h < 24 ? 60 * h + m : Number.NaN}
  return h > 0 && h <= 12 ? 60 * (h % 12 + (meridiem.startsWith('p') ? 12 : 0)) + m : Number.NaN
}

export function signals(text: string, aliases: Periods) {
  const label = normalize(text)
  // Consume both ends of each range first, including ranges whose endpoints are invalid.
  const points: Array<{ span: string; minute: number }> = []
  const rest = label.replace(interval, '\0').replace(single, (span, a: string | undefined, h: string, m?: string, b?: string) => {
    if (!a && !b && (h.length !== 2 || !m)) {return span}
    const minute = minutes(a, h, m, b)
    if (!Number.isFinite(minute)) {return span}
    points.push({ span, minute })
    return '\0'
  })
  const words = periods.flatMap(period => aliases[period].filter(term => includes(rest, term)).map(term => ({ period, term })))
  const ranges = [...label.matchAll(interval)].map(([span, a, h, m, b, c, hh, mm, d]) => {
    const start = minutes(a, h, m, b), end = minutes(c, hh, mm, d)
    let period: Period = 'unclear'
    if (!!(a || b) === !!(c || d) && start < end) {
      if (start >= 300 && end <= 720) {period = 'morning'}
      if (start >= 720 && end <= 1110) {period = 'afternoon'}
    }
    return { span, period, start: Number.isFinite(start) ? start : null, end: Number.isFinite(end) ? end : null }
  })
  const incomplete = partial.test(rest) || (points.length > 0 && extra.test(rest)) ||
    /次日|翌日|第二天|隔[日天]|跨[日夜]|next[ -]day|overnight|\+\s*1\b/.test(rest)
  return { words, ranges, points, incomplete }
}

function pointPeriod(t: number, scoped: boolean): Period {
  if (t >= 300 && t < 720 && (scoped || t <= 660)) {return 'morning'}
  if (t >= 720 && t <= 1110 && (scoped || (t >= 780 && t <= 1080))) {return 'afternoon'}
  return 'unclear'
}

function ownership(cues: Array<ReturnType<typeof signals>>): Period {
  const claims = new Set<Period>()
  let start = 0, end = 1440, seenPoint = false
  for (const { words, ranges, points, incomplete } of cues) {
    const count = ranges.length + points.length
    if (incomplete || count > 1 || (seenPoint && count)) {return 'unclear'}
    const [range] = ranges, [point] = points
    if (range) {
      if (range.start === null || range.end === null || range.start < start || range.end > end) {return 'unclear'}
      start = range.start
      end = range.end
      claims.add(range.period)
    }
    if (point) {
      if (point.minute < start || point.minute > end) {return 'unclear'}
      claims.add(pointPeriod(point.minute, claims.size > 0))
      seenPoint = true
    }
    for (const word of words) {claims.add(word.period)}
  }
  const [claim] = claims
  return claims.size === 1 ? claim : 'unclear'
}

const money = /预算|預算|[经花收]费|[费費](?:用|$|[^\p{L}])|开销|支出|金额|金額|价[格钱]|成本|报价|单价|总价|[¥￥$€£]|\b(?:budget|cost|fee|expense|amount|price|charge|payment)s?\b/iu

export function visited(entry: Entry, areas: Array<Area>, visits: Section['visits']) {
  return visits.some(v => v.visible.includes(entry.key) && areas.every(area =>
    area.kind !== 'tab' || !entry.path.includes(area.key) || v.active.includes(area.key)))
}

export function clockFields(areas: Array<Area>, entries: Array<Entry>, aliases: Periods, visits: Section['visits'] = []) {
  return entries.map(entry => {
    const parents = areas.filter(area => entry.path.includes(area.key))
    const labels = parents.map(({ key, label }) => ({ key, label }))
    labels.push({ key: 'inline', label: entry.label })
    const cues = labels.flatMap(({ key, label }) => {
      const cue = signals(label, aliases)
      return cue.words.length || cue.ranges.length || cue.points.length || cue.incomplete ? [{ key, ...cue }] : []
    })
    const period = ownership(cues)
    // A lone time on a tab is usable only after seeing the field on its active panel.
    const tabPoint = parents.some(area => area.kind === 'tab') && cues.some(cue => cue.points.length)
    const eligible = entry.editable && !!entry.label && ['text', 'textarea'].includes(entry.kind) &&
      !labels.some(item => money.test(item.label)) && (!tabPoint || visited(entry, parents, visits))
    return { key: entry.key, eligible, period, cues }
  })
}

export function clockPlan(areas: Array<Area>, entries: Array<Entry>, aliases: Periods, visits: Section['visits'] = []) {
  const candidates = clockFields(areas, entries, aliases, visits).filter(item => item.eligible && item.period === 'morning')
  const [first] = candidates
  requireThat(!!first, 'no-morning-field')
  const label = entries.find(entry => entry.key === first.key)?.label
  const owner = first.cues.at(-1)?.key
  requireThat(!!owner && !!label && entries.filter(entry => entry.label === label).length === 1, 'section-label')
  return { owner, candidates: candidates.map(item => item.key), key: first.key }
}
