import { createContext } from 'react'

/** A local, removable snapshot, separate from saved drafts and the transcript. */
export type ReplyEdits = { source: string; text: string }

export const ReplyEditsContext = createContext<{
  preview?: ReplyEdits
  disabled: boolean
  stage: (edits?: ReplyEdits) => void
} | null>(null)
