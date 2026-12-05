import { border, color, space } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { createContext, Fragment, useContext, useState } from 'react'
import type { ReactNode } from 'react'
import { makeSearchMatchId, splitTextMatches } from './transcript-search'
import type { SearchMatch } from './transcript-search'

export interface TranscriptSearchContextValue {
  /** Active non-empty query string. */
  query: string
  /** Currently focused match, if any. */
  activeMatch: SearchMatch | undefined
  /** Increments on explicit query changes or prev/next jumps so collapsed blocks re-open when needed. */
  navRevision: number
}

export const TranscriptSearchContext = createContext<TranscriptSearchContextValue | null>(null)

export function useTranscriptSearch(): TranscriptSearchContextValue | null {
  return useContext(TranscriptSearchContext)
}

const styles = create({
  mark: {
    paddingInline: 0,
    borderRadius: space.xs,
    backgroundColor: color.irisWash,
    color: color.ink,
    boxShadow: `inset 0 0 0 ${border.hairline} ${color.iris}`,
    boxDecorationBreak: 'clone',
  },
  active: {
    backgroundColor: color.iris,
    color: color.onIris,
    boxShadow: 'none',
  },
})

export interface HighlightedTextResult {
  nodes: ReactNode
  nextOccurrence: number
}

export function renderHighlightedText(
  text: string,
  search: TranscriptSearchContextValue | null,
  scopeId: string,
  slot: string,
  startOccurrence = 0,
): HighlightedTextResult {
  if (!search || search.query.trim() === '' || text.length === 0) {
    return { nodes: text, nextOccurrence: startOccurrence }
  }
  const parts = splitTextMatches(text, search.query)
  if (parts.length === 1 && parts[0]?.matchIndex === undefined) {
    return { nodes: text, nextOccurrence: startOccurrence }
  }
  let occurrence = startOccurrence
  const activeId = search.activeMatch?.id
  const nodes = parts.map((part, index) => {
    if (part.matchIndex === undefined) {
      return <Fragment key={index}>{part.text}</Fragment>
    }
    const matchId = makeSearchMatchId(scopeId, slot, occurrence++)
    const active = matchId === activeId
    return (
      <mark
        key={index}
        data-testid="search-match"
        data-search-match-id={matchId}
        data-search-active={active ? 'true' : 'false'}
        {...props(styles.mark, active && styles.active)}
      >
        {part.text}
      </mark>
    )
  })
  return { nodes, nextOccurrence: occurrence }
}

export function renderHighlightedLines(
  lines: ReadonlyArray<string>,
  search: TranscriptSearchContextValue | null,
  scopeId: string | undefined,
  slot: string | undefined,
): Array<ReactNode> {
  if (!search || !scopeId || !slot) {
    return lines.map((line) => line || ' ')
  }
  const rendered: Array<ReactNode> = []
  let occurrence = 0
  for (const line of lines) {
    if (line === '') {
      rendered.push(' ')
      continue
    }
    const result = renderHighlightedText(line, search, scopeId, slot, occurrence)
    occurrence = result.nextOccurrence
    rendered.push(result.nodes)
  }
  return rendered
}

export function HighlightedText({
  text,
  scopeId,
  slot,
}: {
  text: string
  scopeId: string
  slot: string
}) {
  const search = useTranscriptSearch()
  const { nodes } = renderHighlightedText(text, search, scopeId, slot)
  return <>{nodes}</>
}

/**
 * Synchronously expands a disclosure or diff block when the active search match targets it,
 * while still allowing the user to manually collapse or re-expand it afterwards.
 */
export function useAutoExpandForSearch(
  open: boolean,
  setOpen: (next: boolean) => void,
  shouldExpand: boolean,
  search: TranscriptSearchContextValue | null,
): void {
  const token = shouldExpand && search?.activeMatch ? `${search.navRevision}:${search.activeMatch.id}` : ''
  const [handledToken, setHandledToken] = useState('')
  if (token !== '' && token !== handledToken) {
    setHandledToken(token)
    if (!open) {setOpen(true)}
  }
}
