import { parseViewProgram, sameViewValue, validViewValue } from './view-program'
import type { ViewValue } from './view-program'

export const answerReaderHeader = 'x-bangent-answer-reader'
export const richViewsHeader = 'x-bangent-rich-views'

export type AnswerBase = { id: string; revision: string }
export type AnswerChange = { name: string; value: ViewValue }
export type AnswerProposal = AnswerBase & { proposalId: string; change: AnswerChange }
export type CurrentAnswer = AnswerBase & {
  program: string
  values: Array<AnswerChange>
  proposal?: Pick<AnswerProposal, 'proposalId' | 'change'>
  undo?: { undoId: string; change: AnswerChange }
}
export type AnswerEdit = AnswerBase & { changes: Array<AnswerChange> }
export type AnswerAction = AnswerBase & { requestId: string } & (
  | { action: 'accept'; proposalId: string }
  | { action: 'undo'; undoId: string }
)

export function answerValueText(label: string, value: ViewValue): string {
  if (!Array.isArray(value)) {return `${label}：${value}`}
  const han = /\p{Script=Han}/u.test(label)
  if (!value.length) {return `${label}${han ? '（0）' : ' (0)'}`}
  return [`${label}${han ? '：' : ':'}`, ...value.map(item => `${item.checked ? '☑' : '☐'} ${item.text}`)].join('\n')
}

/** The same readable lines in the preview and the submitted Pi message. Never submit a partial edit. */
export function answerEditText(current: CurrentAnswer, changes: Array<AnswerChange>): string {
  const fields = parseViewProgram(current.program, 'rich')?.fields
  if (!fields || !Array.isArray(changes) || changes.length > fields.length) {return ''}
  const seen = new Set<string>()
  const lines = []
  for (const change of changes) {
    const field = fields.find(item => item.name === change?.name)
    if (!field || seen.has(field.name) || !validViewValue(field, change.value)) {return ''}
    if (fields.some(item => item !== field && item.label.trim() === field.label.trim())) {return ''}
    const before = current.values.find(item => item.name === field.name)?.value ?? field.initial
    if (sameViewValue(before, change.value)) {return ''}
    lines.push(answerValueText(field.label, change.value))
    seen.add(field.name)
  }
  return lines.join('\n')
}
