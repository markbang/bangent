import type { Page } from '@playwright/test'
import { clockFields, clockPlan, signals, visited } from './clock'
import type { Periods } from './clock'
import { verifySection } from './section'
import type { Section } from './section'
import { requireThat } from './text'

export async function readActions(page: Page) {
  const list = page.getByTestId('message-list')
  const apply = await list.getByRole('button', { name: '应用修改', exact: true }).evaluateAll(buttons => {
    const visibility = { opacityProperty: true, visibilityProperty: true }
    const shown = (el: Element) => el.checkVisibility(visibility) && !!el.getClientRects().length &&
      !el.closest('[hidden],[inert],[aria-hidden=true]')
    return buttons.map(button => {
      const label = button.parentElement?.querySelector<HTMLElement>(':scope > span')
      return { text: label && label === button.previousElementSibling && shown(label) ? label.innerText : '',
        ready: shown(button) && !button.closest(':disabled,[aria-disabled=true]') }
    })
  })
  const undo = await list.getByRole('button', { name: '撤销修改', exact: true }).count()
  return { apply, undo }
}

type Actions = Awaited<ReturnType<typeof readActions>>

export function clockReview(section: Section, aliases: Periods, reply: string, { apply, undo }: Actions) {
  requireThat(!!reply.trim() && undo === 0 && apply.length <= 1, 'clock-actions')
  const review = { reply, ...signals(reply, aliases), semanticReview: 'required' }
  if (!apply.length) {return { ...review, proposal: null }}
  const [{ text, ready }] = apply
  const matches = section.entries.filter(entry => entry.label && text.startsWith(`${entry.label}：`))
  requireThat(ready && matches.length === 1, 'clock-proposal')
  const [{ key, kind, label, value }] = matches
  const suggested = text.slice(label.length + 1)
  const fields = clockFields(section.areas, section.entries, aliases, section.visits)
  const target = fields.find(field => field.key === key)
  requireThat(!!target?.eligible && target.period === 'afternoon' && !!suggested.trim() && suggested.trim() !== value.trim() &&
    (kind === 'textarea' || !/[\r\n]/.test(suggested)) && !section.entries.some(e => e.label && suggested.includes(`${e.label}：`)), 'clock-target')
  return { ...review, proposal: { key, kind, label, value, suggested, period: target.period } }
}

export type ClockEvidence = {
  fields: ReturnType<typeof clockFields>
  actions?: Actions
  review?: ReturnType<typeof clockReview>
}

type Point = { phase: string; replies: Array<string>; section?: Section; clock?: ClockEvidence }

// Reconcile evidence with all visited panels, not just the panel visible when the message was sent.
export function verifyClock(points: Array<Point>, aliases: Periods, value: string, submitted: boolean) {
  const checkpoints = points.filter(p => ['answer', 'edited', 'preview', 'history'].includes(p.phase))
  const phases = ['answer', 'edited', 'preview', ...(submitted ? ['answer'] : []), 'history']
  const initial = checkpoints[0]?.section
  requireThat(!!initial && Bun.deepEquals(checkpoints.map(p => p.phase), phases), 'clock-points')
  const plan = clockPlan(initial.areas, initial.entries, aliases, initial.visits)
  const first = initial.entries.find(entry => entry.key === plan.key)
  requireThat(!!first && Number.isInteger(initial.pick.index) && initial.pick.index >= 0 && value !== first.value &&
    Bun.deepEquals(initial.pick, { ...plan, index: initial.pick.index, kind: first.kind, label: first.label, value: first.value }), 'clock-pick')
  for (const [i, { section, clock, replies }] of checkpoints.entries()) {
    requireThat(!!section && !!clock && section.visits.some(v => v.visible[section.pick.index] === first.key) &&
      section.entries.every(entry => visited(entry, section.areas, section.visits)) &&
      Bun.deepEquals(clock.fields, clockFields(section.areas, section.entries, aliases, section.visits)), 'clock-fields')
    verifySection(initial, section, !i || (!submitted && i === phases.length - 1) ? first.value : value)
    if (submitted && i >= 3) {
      requireThat(!!clock.actions && replies.length === 2 &&
        Bun.deepEquals(clock.review, clockReview(section, aliases, replies[1], clock.actions)), 'clock-review')
      requireThat(Bun.deepEquals(clock, checkpoints[3].clock), 'clock-history')
    }
  }
}
