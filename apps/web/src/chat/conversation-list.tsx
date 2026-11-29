import { Button, TextInput } from '@bangent/ui'
import { border, breakpoint, color, pointer, radius, size, space, type } from '@bangent/ui/tokens.stylex'
import * as stylex from '@stylexjs/stylex'
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { relativeSessionTime } from './session-time'

export type Session = { id: string; title: string; hasMessages: boolean; project: string; running: boolean; updatedAt: number }

export interface ConversationListProps {
  sessions: readonly Session[]
  activeId: string
  onSelect: (id: string) => void
  onRename: (id: string, title: string) => void
  /** The new-session control: a button, or a menu of projects when there is more than one. */
  newSession: ReactNode
  /** Increments to start renaming the active session. */
  renameSignal?: number
  /** Starts renaming the active session once, when the list mounts. */
  renameOnMount?: boolean
  /** Shows only sessions whose title contains this text, ignoring case. */
  query?: string
}


export const maxTitleLength = 200

/** The title the server stores until the first message or a rename names the session. */
export const untitled = 'Untitled'
export const newSessionLabel = 'New session'

export const sessionLabel = (title: string, hasMessages: boolean) => (title === untitled && !hasMessages ? newSessionLabel : title)

const styles = stylex.create({
  root: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'stretch',
    flexGrow: 1,
    gap: space.md,
    minWidth: 0,
  },
  list: {
    display: 'flex',
    flexDirection: 'column',
    margin: 0,
    padding: 0,
    listStyle: 'none',
    minWidth: 0,
  },
  row: {
    boxSizing: 'border-box',
    minWidth: 0,
    paddingInlineStart: space.sm,
    borderRadius: 0,
    borderLeftWidth: border.rule,
    borderLeftStyle: 'solid',
    borderLeftColor: 'transparent',
    backgroundColor: 'transparent',
  },
  current: {
    borderLeftColor: color.ink,
    backgroundColor: color.surface2,
  },
  editing: {
    display: 'flex',
    alignItems: 'center',
    height: { default: size.control, [breakpoint.compact]: size.touchTarget, [breakpoint.stack]: size.touchTarget, [pointer.coarse]: size.touchTarget },
  },
  input: {
    boxSizing: 'border-box',
    height: { default: size.control, [breakpoint.compact]: size.touchTarget, [breakpoint.stack]: size.touchTarget, [pointer.coarse]: size.touchTarget },
    paddingBlock: 0,
    paddingInline: 0,
    backgroundColor: 'transparent',
    borderWidth: 0,
  },
  title: {
    flexGrow: 1,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  placeholder: {
    color: color.ink3,
  },
  noMatches: {
    margin: 0,
    fontSize: type.captionSize,
    color: color.ink3,
  },
  meta: {
    display: 'inline-flex',
    alignItems: 'center',
    flexShrink: 0,
    gap: space.sm,
    marginInlineStart: space.sm,
  },
  project: {
    flexShrink: 0,
    maxWidth: '10ch',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontFamily: type.monoFont,
    fontSize: type.captionSize,
    color: color.ink3,
  },
  time: {
    flexShrink: 0,
    fontVariantNumeric: 'tabular-nums',
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink3,
  },
  live: {
    flexShrink: 0,
    width: size.dot,
    height: size.dot,
    borderRadius: radius.pill,
    backgroundColor: color.iris,
  },
})

export function ConversationList({
  sessions,
  activeId,
  onSelect,
  onRename,
  newSession,
  renameSignal = 0,
  renameOnMount = false,
  query = '',
}: ConversationListProps) {
  const needle = query.trim().toLowerCase()
  const matches = needle ? sessions.filter((session) => sessionLabel(session.title, session.hasMessages).toLowerCase().includes(needle)) : sessions
  const [editing, setEditing] = useState<{ id: string; value: string; initial: string } | null>(null)
  const settled = useRef(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const rowRefs = useRef(new Map<string, HTMLButtonElement>())
  const editingId = editing?.id
  const handledSignal = useRef(renameOnMount ? Number.NaN : renameSignal)

  useEffect(() => {
    const input = inputRef.current
    if (editingId === undefined || !input) return
    input.focus()
    input.select()
  }, [editingId])

  const startEditing = (session: Session) => {
    settled.current = false
    const initial = session.title === untitled && !session.hasMessages ? '' : session.title
    setEditing({ id: session.id, value: initial, initial })
  }

  useEffect(() => {
    if (renameSignal === handledSignal.current) return
    handledSignal.current = renameSignal
    const session = sessions.find((entry) => entry.id === activeId)
    if (session) startEditing(session)
  }, [renameSignal, sessions, activeId])

  const finish = (save: boolean, refocus: boolean) => {
    if (!editing || settled.current) return
    settled.current = true
    if (save && editing.value !== editing.initial) onRename(editing.id, editing.value)
    setEditing(null)
    if (refocus) {
      const id = editing.id
      requestAnimationFrame(() => rowRefs.current.get(id)?.focus())
    }
  }

  const onRowKeyDown = (event: KeyboardEvent<HTMLButtonElement>, session: Session) => {
    if ((event.key === 'r' || event.key === 'R') && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault()
      startEditing(session)
    }
  }

  const onInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Enter') {
      event.preventDefault()
      finish(true, true)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      finish(false, true)
    }
  }
  return (
    <div data-testid="conversation-list" {...stylex.props(styles.root)}>
      {newSession}
      <ul {...stylex.props(styles.list)}>
        {matches.map((session) => {
          const label = sessionLabel(session.title, session.hasMessages)
          const current = session.id === activeId
          return (
            <li key={session.id}>
              {editing?.id === session.id ? (
                <div data-testid="session-row-editing" {...stylex.props(styles.row, styles.editing, current && styles.current)}>
                  <TextInput
                    label="Session title"
                    hideLabel
                    testId="session-title-input"
                    placeholder={newSessionLabel}
                    value={editing.value}
                    maxLength={maxTitleLength}
                    inputRef={inputRef}
                    style={styles.input}
                    onChange={(event) => setEditing({ ...editing, value: event.target.value })}
                    onKeyDown={onInputKeyDown}
                    onBlur={() => finish(true, false)}
                  />
                </div>
              ) : (
                <Button
                  block
                  variant="quiet"
                  data-testid="session-row"
                  title={label}
                  aria-current={current ? 'page' : undefined}
                  style={[styles.row, current && styles.current]}
                  ref={(node: HTMLButtonElement | null) => {
                    if (node) rowRefs.current.set(session.id, node)
                    else rowRefs.current.delete(session.id)
                  }}
                  onClick={() => onSelect(session.id)}
                  onDoubleClick={() => startEditing(session)}
                  onKeyDown={(event) => onRowKeyDown(event, session)}
                >
                  <span {...stylex.props(styles.title, !session.hasMessages && styles.placeholder)}>{label}</span>
                  {session.project !== '.' || session.hasMessages || session.running ? (
                    <span {...stylex.props(styles.meta)}>
                      {session.project !== '.' ? <span data-testid="session-project" title={session.project} {...stylex.props(styles.project)}>{session.project}</span> : null}
                      {session.hasMessages ? (
                        <span data-testid="session-time" title={new Date(session.updatedAt).toLocaleString()} {...stylex.props(styles.time)}>
                          {relativeSessionTime(session.updatedAt)}
                        </span>
                      ) : null}
                      {session.running ? <span aria-label="Running" role="img" {...stylex.props(styles.live)} /> : null}
                    </span>
                  ) : null}
                </Button>
              )}
            </li>
          )
        })}
      </ul>
      {needle && matches.length === 0 ? <p role="status" {...stylex.props(styles.noMatches)}>No matching sessions</p> : null}
    </div>
  )
}
