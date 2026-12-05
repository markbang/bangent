import { border, color, space } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { createContext, useContext, useState } from 'react'
import type { ReactNode } from 'react'
import type { TextMatchOffset } from './history-search'

export type HistoryHighlight = {
  messageId: string
  messageSlot?: number
  stepId?: string
  slot: string
  range: TextMatchOffset
  output?: boolean
  diff?: boolean
  summary?: boolean
  markdown?: boolean
}

export const TranscriptSearchContext = createContext<HistoryHighlight | null>(null)

export function useTranscriptSearch() {
  return useContext(TranscriptSearchContext)
}

const styles = create({
  mark: {
    borderRadius: space.xs,
    backgroundColor: color.iris,
    color: color.onIris,
    boxShadow: `inset 0 0 0 ${border.hairline} ${color.iris}`,
    boxDecorationBreak: 'clone',
  },
})

export function markRange(text: string, range?: TextMatchOffset): ReactNode {
  if (!range || range.start >= text.length || range.end <= 0) {return text}
  const start = Math.max(0, range.start)
  return <>{text.slice(0, start)}<mark data-testid="search-match" data-search-active="true" {...props(styles.mark)}>{text.slice(start, range.end)}</mark>{text.slice(range.end)}</>
}

export function renderHighlightedLines(lines: ReadonlyArray<string>, range?: TextMatchOffset): Array<ReactNode> {
  let start = 0
  return lines.map((line) => {
    const nodes = line ? markRange(line, range && { start: range.start - start, end: range.end - start }) : ' '
    start += line.length + 1
    return nodes
  })
}

export function HighlightedText({ text, scopeId, slot }: { text: string; scopeId: string; slot: string }) {
  const search = useTranscriptSearch()
  const stepId = search?.stepId ?? (search?.messageSlot === undefined ? undefined : `${search.messageId}:${search.messageSlot}`)
  const matches = search && (stepId === undefined ? scopeId === search.messageId && search.slot === slot : slot === `${search.slot}:${stepId}`)
  return <>{markRange(text, matches ? search.range : undefined)}</>
}

export function useAutoExpandForSearch(open: boolean, setOpen: (next: boolean) => void, target: HistoryHighlight | null): void {
  const [handled, setHandled] = useState<HistoryHighlight | null>(null)
  if (target && target !== handled) {
    setHandled(target)
    if (!open) {setOpen(true)}
  }
}
