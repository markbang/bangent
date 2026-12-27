import type { AnswerBase, AnswerEdit, CurrentAnswer } from '@bangent/sdk'
import { createContext } from 'react'

/** A local, removable snapshot, separate from saved drafts and the transcript. */
export type ReplyEdits = { text: string; answerEdit: AnswerEdit }

export function sameAnswer(base: AnswerBase, current?: CurrentAnswer) {
  return base.id === current?.id && base.revision === current.revision
}

export const ReplyEditsContext = createContext<{
  preview?: ReplyEdits
  current?: CurrentAnswer
  resolving: boolean
  busy: boolean
  refresh: () => void
  stage: (edits?: ReplyEdits) => void
} | null>(null)
