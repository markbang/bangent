import { answerEditText, sameViewValue, validViewValue } from '@bangent/protocol'
import type { AnswerChange, CurrentAnswer, ViewField, ViewValue } from '@bangent/protocol'
import type { ReplyEdits } from './reply-edits'

type Inputs = ReadonlyMap<string, ViewValue>

function inputValue(field: ViewField, raw: ViewValue) {
  return field.kind === 'Input' && field.type === 'number' ? (raw === '' ? null : Number(raw)) : raw
}

/** A confirmation can arrive after another local edit to the same field. */
export function retainInputs(fields: Array<ViewField>, inputs: Inputs, baseline: Inputs, saved: Inputs) {
  const retained = new Map(inputs)
  for (const field of fields) {
    const raw = inputs.get(field.name)
    const next = saved.get(field.name) ?? field.initial
    const value = raw === undefined ? null : inputValue(field, raw)
    if (value !== null && !sameViewValue(next, baseline.get(field.name) ?? field.initial) && sameViewValue(value, next)) {
      retained.delete(field.name)
    }
  }
  return retained
}

/** Calculations see null, never a stale value, while the control keeps its editable raw text. */
export function answerDraft(fields: Array<ViewField>, inputs: Inputs, saved: Inputs) {
  const values = new Map<string, ViewValue | null>()
  const changes: Array<AnswerChange> = []
  let invalid = false
  for (const field of fields) {
    const name = field.name
    const before = saved.get(name) ?? field.initial
    const raw = inputs.get(name)
    const value = raw === undefined ? before : inputValue(field, raw)
    if (value === null || !validViewValue(field, value)) {
      invalid = true
      values.set(name, null)
      continue
    }
    values.set(name, value)
    if (!sameViewValue(value, before)) {
      if (fields.some(item => item !== field && item.label.trim() === field.label.trim())) {invalid = true}
      changes.push({ name, value })
    }
  }
  const ready = !invalid && changes.length > 0
  // Compile the wire preview only at the explicit handoff, not on every slider movement.
  function preview(current: CurrentAnswer): ReplyEdits | undefined {
    if (!ready) {return}
    const text = answerEditText(current, changes)
    if (text) {return { text, answerEdit: { id: current.id, revision: current.revision, changes } }}
  }
  return { values, ready, preview }
}
