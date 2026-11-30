import { Button, Icon, IconButton, TextInput, ThinkingIndicator } from '@bangent/ui'
import { border, breakpoint, color, pointer, size, space, type } from '@bangent/ui/tokens.stylex'
import type { Project, SessionListEntry as Session } from '@bangent/sdk'
import { create, props } from '@stylexjs/stylex'
import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { relativeSessionTime } from './session-time'

export interface ConversationListProps {
  projects: ReadonlyArray<Project>
  sessions: ReadonlyArray<Session>
  activeId: string
  activeProject?: string
  onSelect: (id: string) => void
  onRename: (id: string, title: string) => void
  onNewSession: (project?: string) => void
  onNewProject: () => void
  onDeleteProject: (project: Project) => void
  /** Increments to start renaming the active session. */
  renameSignal?: number
  /** Starts renaming the active session once, when the list mounts. */
  renameOnMount?: boolean
  /** Shows only sessions whose title or project contains this text, ignoring case. */
  query?: string
}

export const maxTitleLength = 200

/** The title the server stores until the first message or a rename names the session. */
export const untitled = 'Untitled'
export const newSessionLabel = 'New session'
const collapsedPreviewLimit = 5

export const sessionLabel = (title: string, hasMessages: boolean) => (title === untitled && !hasMessages ? newSessionLabel : title)

/** Regular projects sorted alphabetically, with the `platform` config project kept at the bottom. */
export function orderProjects(projects: ReadonlyArray<Project>): Array<Project> {
  return [...projects].sort((a, b) => {
    if (a.id === 'platform' && b.id !== 'platform') {return 1}
    if (b.id === 'platform' && a.id !== 'platform') {return -1}
    return a.name.localeCompare(b.name)
  })
}

const styles = create({
  root: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'stretch',
    flexGrow: 1,
    gap: space.md,
    minWidth: 0,
  },
  sectionHeader: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.xs,
    paddingTop: space.xs,
  },
  sectionTitle: {
    margin: 0,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    fontWeight: type.controlWeight,
    color: color.ink3,
  },
  groups: {
    display: 'flex',
    flexDirection: 'column',
    gap: space.md,
    minWidth: 0,
  },
  group: {
    display: 'flex',
    flexDirection: 'column',
    gap: 0,
    minWidth: 0,
  },
  groupHeader: {
    display: 'flex',
    alignItems: 'center',
    gap: space.xs,
    minWidth: 0,
  },
  projectButton: {
    flexGrow: 1,
    minWidth: 0,
    paddingInline: space.xs,
    color: color.ink2,
    fontWeight: type.controlWeight,
  },
  projectButtonActive: {
    color: color.ink,
  },
  projectName: {
    flexGrow: 1,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  otherLabel: {
    margin: 0,
    paddingInline: space.xs,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    fontWeight: type.controlWeight,
    color: color.ink3,
  },
  list: {
    display: 'flex',
    flexDirection: 'column',
    margin: 0,
    padding: 0,
    paddingInlineStart: space.md,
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
  empty: {
    margin: 0,
    paddingInlineStart: space.xl,
    paddingBlock: space.xs,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink3,
  },
  more: {
    justifyContent: 'flex-start',
    paddingInlineStart: space.sm,
    fontSize: type.captionSize,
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
  time: {
    flexShrink: 0,
    fontVariantNumeric: 'tabular-nums',
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink3,
  },
  live: { color: color.iris, display: 'inline-flex' },
})

export function ConversationList({
  projects,
  sessions: allSessions,
  activeId,
  activeProject,
  onSelect,
  onRename,
  onNewSession,
  onNewProject,
  onDeleteProject,
  renameSignal = 0,
  renameOnMount = false,
  query = '',
}: ConversationListProps) {
  const [archiveOpen, setArchiveOpen] = useState(false)
  const sessions = allSessions.filter((session) => !session.archived)
  const needle = query.trim().toLowerCase()
  const [editing, setEditing] = useState<{ id: string; value: string; initial: string } | null>(null)
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const [expandedAll, setExpandedAll] = useState<ReadonlySet<string>>(() => new Set())
  const settled = useRef<typeof editing>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const rowRefs = useRef(new Map<string, HTMLButtonElement>())
  const editingId = editing?.id
  const [handledSignal, setHandledSignal] = useState(renameOnMount ? Number.NaN : renameSignal)
  const [previousProject, setPreviousProject] = useState(activeProject)

  useEffect(() => {
    const input = inputRef.current
    if (editingId === undefined || !input) {return}
    input.focus()
    input.select()
  }, [editingId])

  if (activeProject !== previousProject) {
    setPreviousProject(activeProject)
    if (activeProject !== undefined && collapsed.has(activeProject)) {
      const next = new Set(collapsed)
      next.delete(activeProject)
      setCollapsed(next)
    }
  }

  const startEditing = (session: Session) => {
    const initial = session.title === untitled && !session.hasMessages ? '' : session.title
    setEditing({ id: session.id, value: initial, initial })
  }

  if (handledSignal !== renameSignal) {
    setHandledSignal(renameSignal)
    const session = allSessions.find((entry) => entry.id === activeId)
    if (session?.archived) {setArchiveOpen(true)}
    if (session) {startEditing(session)}
  }

  const finish = (save: boolean, refocus: boolean) => {
    if (!editing || settled.current === editing) {return}
    settled.current = editing
    if (save && editing.value !== editing.initial) {onRename(editing.id, editing.value)}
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
    if (event.nativeEvent.isComposing || event.keyCode === 229) {return}
    if (event.key === 'Enter') {
      event.preventDefault()
      finish(true, true)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      finish(false, true)
    }
  }

  const toggleProject = (id: string) => {
    setCollapsed((current) => {
      const next = new Set(current)
      if (next.has(id)) {next.delete(id)}
      else {next.add(id)}
      return next
    })
  }

  const toggleShowAll = (id: string) => {
    setExpandedAll((current) => {
      const next = new Set(current)
      if (next.has(id)) {next.delete(id)}
      else {next.add(id)}
      return next
    })
  }

  const ordered = orderProjects(projects)
  const knownIds = new Set(ordered.map((project) => project.id))
  const sessionMatches = (session: Session) =>
    !needle || sessionLabel(session.title, session.hasMessages).toLowerCase().includes(needle) || session.project.toLowerCase().includes(needle)

  const archived = allSessions.filter((session) => session.archived && sessionMatches(session))
  const renderSessionRow = (session: Session) => {
    const label = sessionLabel(session.title, session.hasMessages)
    const current = session.id === activeId
    return (
      <li key={session.id}>
        {editing?.id === session.id ? (
          <div data-testid="session-row-editing" {...props(styles.row, styles.editing, current && styles.current)}>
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
              if (node) {rowRefs.current.set(session.id, node)}
              else {rowRefs.current.delete(session.id)}
            }}
            onClick={() => onSelect(session.id)}
            onDoubleClick={() => startEditing(session)}
            onKeyDown={(event) => onRowKeyDown(event, session)}
          >
            <span {...props(styles.title, !session.hasMessages && styles.placeholder)}>{label}</span>
            {session.hasMessages || session.running ? (
              <span {...props(styles.meta)}>
                {session.hasMessages ? (
                  <span data-testid="session-time" title={new Date(session.updatedAt).toLocaleString()} {...props(styles.time)}>
                    {relativeSessionTime(session.updatedAt)}
                  </span>
                ) : null}
                {session.running ? <span {...props(styles.live)}><ThinkingIndicator label="Running" /></span> : null}
              </span>
            ) : null}
          </Button>
        )}
      </li>
    )
  }

  const projectTarget = activeProject !== undefined && knownIds.has(activeProject) ? activeProject : ordered[0]?.id
  const ungrouped = sessions.filter((session) => !knownIds.has(session.project)).filter(sessionMatches)
  const visibleGroups = ordered
    .map((project) => {
      const all = sessions.filter((session) => session.project === project.id)
      const matched = needle ? all.filter(sessionMatches) : all
      const nameMatched = needle !== '' && project.name.toLowerCase().includes(needle)
      return { project, items: nameMatched && matched.length === 0 ? all : matched, show: !needle || matched.length > 0 || nameMatched }
    })
    .filter((entry) => entry.show)
  const totalVisibleSessions = visibleGroups.reduce((sum, entry) => sum + entry.items.length, 0) + ungrouped.length

  return (
    <div data-testid="conversation-list" {...props(styles.root)}>
      <Button block variant="line" data-testid="new-chat" onClick={() => onNewSession(projectTarget)}>
        <Icon name="plus" />
        New chat
      </Button>
      <div {...props(styles.sectionHeader)}>
        <h2 {...props(styles.sectionTitle)}>Projects</h2>
        <IconButton name="plus" label="New project" data-testid="new-project" onClick={onNewProject} />
      </div>
      <div {...props(styles.groups)}>
        {visibleGroups.map(({ project, items }) => {
          const isOpen = needle !== '' || !collapsed.has(project.id)
          const isCurrent = project.id === activeProject
          const activeIndex = items.findIndex((session) => session.id === activeId)
          const showAll = needle !== '' || expandedAll.has(project.id) || activeIndex >= collapsedPreviewLimit
          const displayed = showAll ? items : items.slice(0, collapsedPreviewLimit)
          const hiddenCount = items.length - displayed.length
          return (
            <section key={project.id} data-testid="project-group" data-project={project.id} {...props(styles.group)}>
              <div {...props(styles.groupHeader)}>
                <Button
                  block
                  variant="quiet"
                  data-testid="project-toggle"
                  aria-expanded={isOpen}
                  title={project.path}
                  style={[styles.projectButton, isCurrent && styles.projectButtonActive]}
                  onClick={() => toggleProject(project.id)}
                >
                  <Icon name="folder" tone={isCurrent ? 'inherit' : 'muted'} />
                  <span {...props(styles.projectName)}>{project.name}</span>
                </Button>
                {project.id !== 'platform' && project.id !== '.' ? (
                  <IconButton name="trash" label={navigator.language.startsWith('zh') ? `删除项目 ${project.name}` : `Delete project ${project.name}`} onClick={() => onDeleteProject(project)} />
                ) : null}
                <IconButton
                  name="plus"
                  label={`New chat in ${project.name}`}
                  data-testid="project-new-chat"
                  onClick={() => onNewSession(project.id)}
                />
              </div>
              {isOpen ? (
                items.length > 0 ? (
                  <ul {...props(styles.list)}>
                    {displayed.map(renderSessionRow)}
                    {hiddenCount > 0 ? (
                      <li>
                        <Button block variant="quiet" style={styles.more} onClick={() => toggleShowAll(project.id)}>
                          Show {hiddenCount} more
                        </Button>
                      </li>
                    ) : items.length > collapsedPreviewLimit && expandedAll.has(project.id) && !needle ? (
                      <li>
                        <Button block variant="quiet" style={styles.more} onClick={() => toggleShowAll(project.id)}>
                          Show fewer
                        </Button>
                      </li>
                    ) : null}
                  </ul>
                ) : !needle ? (
                  <p {...props(styles.empty)}>No sessions</p>
                ) : null
              ) : null}
            </section>
          )
        })}
        {ungrouped.length > 0 ? (
          <section data-testid="project-group" data-project="." {...props(styles.group)}>
            <p {...props(styles.otherLabel)}>Other</p>
            <ul {...props(styles.list)}>{ungrouped.map(renderSessionRow)}</ul>
          </section>
        ) : null}
      </div>
      {archived.length > 0 ? <section>
        <Button variant="quiet" aria-expanded={archiveOpen} onClick={() => setArchiveOpen(!archiveOpen)}>Archived ({archived.length})</Button>
        {archiveOpen ? <ul {...props(styles.list)}>{archived.map(renderSessionRow)}</ul> : null}
      </section> : null}
      {needle && totalVisibleSessions === 0 && visibleGroups.length === 0 && archived.length === 0 ? (
        <p role="status" {...props(styles.noMatches)}>
          No matching sessions
        </p>
      ) : null}
    </div>
  )
}
