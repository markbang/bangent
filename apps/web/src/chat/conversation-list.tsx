import { Button, Icon, TextInput } from '@bangent/ui'
import { border, color, radius, size, space, type } from '@bangent/ui/tokens.stylex'
import * as stylex from '@stylexjs/stylex'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'

export type Session = { id: string; title: string }
export type SandboxState = 'running' | 'paused' | 'destroyed'

export interface ConversationListProps {
  sessions: readonly Session[]
  activeId: string
  onSelect: (id: string) => void
  onRename: (id: string, title: string) => void
  onNew: () => void
  sandboxState: SandboxState
  onPauseSandbox: () => void
  onDestroySandbox: () => void
  /** Increments to start renaming the active session. */
  renameSignal?: number
  /** Starts renaming the active session once, when the list mounts. */
  renameOnMount?: boolean
  /** Shows only sessions whose title contains this text, ignoring case. */
  query?: string
}

const sandboxLabel: Record<SandboxState, string> = { running: 'Running', paused: 'Paused', destroyed: 'Destroyed' }

export const maxTitleLength = 200

/** Shared titles get their 1-based ordinal in list order, so equal names stay distinguishable. */
export function displayTitles(sessions: readonly Session[]): string[] {
  const counts = new Map<string, number>()
  for (const session of sessions) counts.set(session.title, (counts.get(session.title) ?? 0) + 1)
  const seen = new Map<string, number>()
  return sessions.map(({ title }) => {
    if (counts.get(title)! < 2) return title
    const ordinal = (seen.get(title) ?? 0) + 1
    seen.set(title, ordinal)
    return `${ordinal} · ${title}`
  })
}

const styles = stylex.create({
  root: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: space.sm,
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
  },
  current: {
    borderLeftColor: color.ink,
  },
  editing: {
    display: 'flex',
    alignItems: 'center',
    height: size.control,
  },
  input: {
    boxSizing: 'border-box',
    height: size.control,
    paddingBlock: 0,
    borderBottomWidth: 0,
  },
  title: {
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  sandbox: {
    display: 'flex',
    flexDirection: 'column',
    gap: space.xs,
    minWidth: 0,
    marginTop: space.lg,
  },
  heading: {
    display: 'flex',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: space.md,
    margin: 0,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    fontWeight: type.controlWeight,
    color: color.ink3,
  },
  state: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: size.iconGap,
    fontWeight: 'normal',
  },
  dot: {
    flexShrink: 0,
    width: size.dot,
    height: size.dot,
    borderRadius: radius.pill,
  },
  running: { backgroundColor: color.ok },
  paused: { backgroundColor: color.ember },
  destroyed: { backgroundColor: color.bad },
  actions: {
    display: 'flex',
    gap: space.lg,
  },
})

export function ConversationList({
  sessions,
  activeId,
  onSelect,
  onRename,
  onNew,
  sandboxState,
  onPauseSandbox,
  onDestroySandbox,
  renameSignal = 0,
  renameOnMount = false,
  query = '',
}: ConversationListProps) {
  const destroyed = sandboxState === 'destroyed'
  const labels = displayTitles(sessions)
  const needle = query.trim().toLowerCase()
  const [editing, setEditing] = useState<{ id: string; value: string } | null>(null)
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
    setEditing({ id: session.id, value: session.title })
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
    const original = sessions.find((session) => session.id === editing.id)?.title
    if (save && editing.value !== original) onRename(editing.id, editing.value)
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
      <Button block variant="quiet" data-testid="new-chat" onClick={onNew}>
        <Icon name="plus" />
        New chat
      </Button>
      <ul {...stylex.props(styles.list)}>
        {sessions.map((session, index) => {
          if (needle && !session.title.toLowerCase().includes(needle)) return null
          const current = session.id === activeId
          return (
            <li key={session.id}>
              {editing?.id === session.id ? (
                <div data-testid="session-row-editing" {...stylex.props(styles.row, styles.editing, current && styles.current)}>
                  <TextInput
                    label="Session title"
                    hideLabel
                    testId="session-title-input"
                    value={editing.value}
                    maxLength={maxTitleLength}
                    inputRef={inputRef}
                    style={styles.input}
                    onChange={(event) => setEditing({ id: session.id, value: event.target.value })}
                    onKeyDown={onInputKeyDown}
                    onBlur={() => finish(true, false)}
                  />
                </div>
              ) : (
                <Button
                  block
                  variant="quiet"
                  data-testid="session-row"
                  title={session.title}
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
                  <span {...stylex.props(styles.title)}>{labels[index]}</span>
                </Button>
              )}
            </li>
          )
        })}
      </ul>
      <section aria-label="Sandbox" {...stylex.props(styles.sandbox)}>
        <h3 {...stylex.props(styles.heading)}>
          Sandbox
          <span data-testid="sandbox-state" {...stylex.props(styles.state)}>
            <span aria-hidden="true" {...stylex.props(styles.dot, styles[sandboxState])} />
            {sandboxLabel[sandboxState]}
          </span>
        </h3>
        <div {...stylex.props(styles.actions)}>
          <Button variant="quiet" data-testid="pause-sandbox" disabled={sandboxState !== 'running'} onClick={onPauseSandbox}>
            <Icon name="pause" />
            Pause
          </Button>
          <Button variant="quiet" data-testid="destroy-sandbox" disabled={destroyed} onClick={onDestroySandbox}>
            <Icon name="square-x" />
            Destroy
          </Button>
        </div>
      </section>
    </div>
  )
}
