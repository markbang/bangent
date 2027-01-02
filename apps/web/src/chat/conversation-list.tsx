import { Button, Icon, IconButton, Menu, Popover, Spinner, TextInput, visuallyHidden } from '@bangent/ui'
import { border, breakpoint, color, focus, motion, pointer, radius, size, space, type } from '@bangent/ui/tokens.stylex'
import type { Project, SessionListEntry as Session } from '@bangent/sdk'
import { create, defaultMarker, props, when } from '@stylexjs/stylex'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
import { useI18n } from '../i18n/locale'
import { translator } from '../i18n/translate'
import type { Translate } from '../i18n/translate'
import { LoadingSkeleton, LoadingStatus } from './loading-skeleton'
import { readablePrompt } from './memory-text'
import { sessionStatus } from './session-attention'
import { railStyles } from './rail-styles'
import { ScrollThumb } from './scroll-thumb'
import { sessionMonth, sessionTimePresentation, useSessionNow } from './session-time'

/** The scope that shows every project's sessions. */
export const allProjects = 'all'

export interface ConversationListProps {
  sheet: boolean
  prepareTranscript?: (() => void) | undefined
  projects: ReadonlyArray<Project>
  /** The page of live sessions the rail shows: the server has already matched the scope and the search. */
  sessions: ReadonlyArray<Session>
  unconfirmed: ReadonlyMap<string, string>
  loading: boolean
  /** Whether a page follows, and the list asks for it when the reader reaches the end. */
  hasMore: boolean
  loadingMore: boolean
  onLoadMore: () => void
  archived: ReadonlyArray<Session>
  archivedCount: number
  archivedLoading: boolean
  archivedLoadingMore: boolean
  archivedHasMore: boolean
  onLoadArchivedMore: () => void
  archiveOpen: boolean
  onArchiveOpenChange: (open: boolean) => void
  /** Live sessions per project id: the scope picker's counts. */
  counts: Readonly<Record<string, number>>
  activeId: string
  /** The project the list is scoped to, or `all` for every project. */
  scope: string
  onSelectScope: (scope: string) => void
  /** `pointer` is true for a click, false for Enter or Space, which keep the keyboard in the list. */
  onSelect: (id: string, pointer: boolean, project?: string) => void
  onRename: (id: string, title: string) => void
  onArchive: (id: string) => void
  onProjectSettings?: ((project: Project) => void) | undefined
  onRestore?: (id: string) => void
  restoringIds?: ReadonlySet<string>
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

export const sessionLabel = (title: string, hasMessages: boolean, t: Translate = translator('en')) =>
  title === untitled && !hasMessages ? t('nav.newSession') : readablePrompt(title) || t('memory.untitled')

/** Regular projects sorted alphabetically, with the `platform` config project kept at the bottom. */
export function orderProjects(projects: ReadonlyArray<Project>): Array<Project> {
  return [...projects].sort((a, b) => {
    if (a.id === 'platform' && b.id !== 'platform') {return 1}
    if (b.id === 'platform' && a.id !== 'platform') {return -1}
    return a.name.localeCompare(b.name)
  })
}

const styles = create({
  column: {
    display: 'flex',
    flexDirection: 'column',
    gap: space.md,
    minWidth: 0,
  },
  pinned: { flexShrink: 0, display: 'grid', gap: space.xs },
  day: {
    paddingInline: size.railInset, paddingBlockStart: space.xl, paddingBlockEnd: space.xs,
    color: color.ink3, fontSize: type.captionSize, lineHeight: type.captionLineHeight,
    fontWeight: type.controlWeight, ':first-child': { paddingBlockStart: space.xs },
  },
  // Revealing the menu must not resize the row or move its title under the pointer.
  actions: {
    flexShrink: 0,
    visibility: { default: 'hidden', [pointer.coarse]: 'visible', [breakpoint.stack]: 'visible' },
    [when.ancestor(':hover')]: { visibility: 'visible' },
    [when.ancestor(':focus-within')]: { visibility: 'visible' },
  },
  root: { flexGrow: 1, flexBasis: 0, minHeight: 0 },
  scrollWrap: { position: 'relative', display: 'flex', flexDirection: 'column', flexGrow: 1, minWidth: 0, minHeight: 0 },
  scroll: {
    flexGrow: 1,
    minWidth: 0,
    minHeight: 0,
    overflowY: 'auto',
    overscrollBehavior: 'contain',
  },
  railScroll: { scrollbarWidth: 'none' },
  scopeRow: {
    display: 'flex',
    alignItems: 'center',
    gap: space.xs,
    minWidth: 0,
  },
  scopeButton: {
    flexGrow: 1,
    justifyContent: 'flex-start',
    gap: space.sm,
    minWidth: 0,
    color: color.ink,
  },
  scopeName: {
    flexGrow: 1,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    textAlign: 'start',
  },
  panel: {
    display: 'flex',
    flexDirection: 'column',
    gap: space.xs,
    boxSizing: 'border-box',
    width: size.modelPicker,
    maxWidth: 'calc(100vw - 2rem)',
    minWidth: 0,
  },
  options: {
    display: 'flex',
    flexDirection: 'column',
    maxHeight: '40dvh',
    margin: 0,
    padding: 0,
    overflowY: 'auto',
    listStyle: 'none',
    minWidth: 0,
  },
  option: {
    flexGrow: 1,
    justifyContent: 'flex-start',
    minWidth: 0,
    outlineOffset: `calc(-1 * ${focus.width})`,
    color: color.ink2,
  },
  optionCurrent: {
    backgroundColor: color.surface2,
    color: color.ink,
    fontWeight: type.headingWeight,
  },
  optionName: {
    flexGrow: 1,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  optionCount: {
    flexShrink: 0,
    fontVariantNumeric: 'tabular-nums',
    fontSize: type.captionSize,
    color: color.ink3,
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
    borderRadius: radius.md,
    fontWeight: 'normal',
    minHeight: { default: size.control, [breakpoint.stack]: space.x3l, [pointer.coarse]: size.touchTarget },
  },
  currentTitle: {
    fontWeight: type.headingWeight,
    textDecorationLine: { default: 'none', '@media (forced-colors: active)': 'underline' },
  },
  currentInSheet: { backgroundColor: color.surface2 },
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
    outlineOffset: `calc(-1 * ${focus.width})`,
  },
  title: {
    flexGrow: 1,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  expanded: {
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: 0,
  },
  pressed: { backgroundColor: color.surfacePressed },
  unread: {
    width: size.dot,
    height: size.dot,
    borderRadius: radius.pill,
    backgroundColor: { default: color.iris, '@media (forced-colors: active)': 'ButtonText' },
  },
  attention: { color: color.iris },
  failure: { color: color.bad },
  statusLabel: {
    flexShrink: 0,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink3,
  },
  placeholder: {
    color: color.ink3,
  },
  empty: {
    margin: 0,
    paddingInlineStart: space.xs,
    paddingBlock: space.xs,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink3,
  },
  listEmpty: { paddingInlineStart: size.railInset },
  meta: {
    display: 'inline-flex',
    alignItems: 'center',
    flexShrink: 0,
    gap: space.sm,
    minWidth: 0,
    fontWeight: 'normal',
    fontSize: type.captionSize,
    minHeight: `${type.captionLineHeight}em`,
  },
  project: {
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink3,
  },
  time: {
    flexShrink: 0,
    marginInlineStart: 'auto',
    minInlineSize: '4ch',
    textAlign: 'end',
    fontVariantNumeric: 'tabular-nums',
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink3,
  },
  timeIdle: {
    display: 'none',
    [when.ancestor(':hover')]: { display: 'inline-flex' },
    [when.ancestor(':focus-visible')]: { display: 'inline-flex' },
  },
  live: { color: color.iris, display: 'inline-flex' },
  more: {
    paddingBlock: space.sm,
    textAlign: 'center',
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink3,
  },
  archiveSection: {
    display: 'flex',
    flexDirection: 'column',
    flexShrink: 0,
    boxSizing: 'border-box',
    maxHeight: '50%',
    minHeight: 0,
    gap: space.xs,
    paddingTop: space.sm,
    borderTopWidth: border.hairline,
    borderTopStyle: 'solid',
    borderTopColor: color.hairline,
    minWidth: 0,
  },
  archiveToggle: {
    justifyContent: 'flex-start',
    gap: space.sm,
    color: color.ink2,
  },
  archiveChevron: {
    display: 'inline-flex',
    flexShrink: 0,
    transform: 'rotate(-90deg)',
    transitionProperty: 'transform',
    transitionDuration: motion.fast,
    transitionTimingFunction: motion.ease,
  },
  archiveChevronOpen: {
    transform: 'rotate(0deg)',
  },
  archivedItem: {
    display: 'flex',
    alignItems: 'center',
    gap: space.xs,
    minWidth: 0,
  },
  archivedRowButton: {
    width: 'auto',
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
  },
})

function SessionScroll({ sheet, archived = false, children }: { sheet: boolean; archived?: boolean; children: ReactNode }) {
  const { t } = useI18n()
  const container = useRef<HTMLDivElement>(null)
  if (sheet) {return <div {...props(styles.scroll)}>{children}</div>}
  const Container = archived ? 'div' : 'nav'
  return (
    <div {...props(styles.scrollWrap)}>
      <Container ref={container} aria-label={archived ? undefined : t('nav.sessions')} {...props(styles.scroll, styles.railScroll)}>
        {children}
      </Container>
      <ScrollThumb container={container} testId={archived ? 'archived-session-scroll-thumb' : 'session-scroll-thumb'} />
    </div>
  )
}

/** The end of a page: the next one is asked for as it comes into view, so the rail fills as the reader scrolls. */
function LoadMore({ onVisible, loading }: { onVisible: () => void; loading: boolean }) {
  const { t } = useI18n()
  const ref = useRef<HTMLLIElement>(null)
  const reach = useEffectEvent(onVisible)
  useEffect(() => {
    const node = ref.current
    if (!node || loading) {return}
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {reach()}
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [loading])
  return <li ref={ref} data-testid="session-list-more" {...props(styles.more)}>{loading ? t('common.loading') : null}</li>
}

interface ScopePickerProps {
  projects: ReadonlyArray<Project>
  counts: Readonly<Record<string, number>>
  scope: string
  onSelect: (scope: string) => void
  onNewProject: () => void
}

/** The project list behind the scope row: searchable, with the session count that makes a project worth opening. */
function ScopePicker({ projects, counts, scope, onSelect, onNewProject }: ScopePickerProps) {
  const { t } = useI18n()
  const [draft, setDraft] = useState('')
  const needle = draft.trim().toLowerCase()
  const shown = projects.filter((project) => needle === '' || project.id.toLowerCase().includes(needle) || project.name.toLowerCase().includes(needle))
  const pick = (next: string) => {
    onSelect(next)
    setDraft('')
  }
  return (
    <div {...props(styles.panel)}>
      <TextInput
        label={t('nav.searchProjects')}
        hideLabel
        placeholder={t('nav.searchProjects')}
        testId="scope-search"
        value={draft}
        autoFocus
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {event.stopPropagation(); setDraft('')}
        }}
      />
      <ul {...props(styles.options)}>
        <li>
          <Button
            block
            variant="quiet"
            data-testid="scope-option"
            data-scope={allProjects}
            aria-current={scope === allProjects ? 'true' : undefined}
            style={[styles.option, scope === allProjects && styles.optionCurrent]}
            onClick={() => pick(allProjects)}
          >
            <span {...props(styles.optionName)}>{t('nav.allProjects')}</span>
            <span {...props(styles.optionCount)}>{Object.values(counts).reduce((sum, count) => sum + count, 0)}</span>
          </Button>
        </li>
        {shown.map((project) => (
          <li key={project.id}>
            <Button
              block
              variant="quiet"
              data-testid="scope-option"
              data-scope={project.id}
              title={project.path}
              aria-current={scope === project.id ? 'true' : undefined}
              style={[styles.option, scope === project.id && styles.optionCurrent]}
              onClick={() => pick(project.id)}
            >
              <span {...props(styles.optionName)}>{project.name}</span>
              {counts[project.id] ? <span {...props(styles.optionCount)}>{counts[project.id]}</span> : null}
            </Button>
          </li>
        ))}
      </ul>
      {shown.length === 0 ? <p {...props(styles.empty)}>{t('nav.noMatchingProjects')}</p> : null}
      <Button block variant="quiet" data-testid="scope-new-project" style={styles.option} onClick={onNewProject}>
        <Icon name="plus" />
        {t('nav.newProject')}
      </Button>
    </div>
  )
}

// Compare calendar days, not elapsed hours: local midnight can be 23 or 25 hours apart.
const localDay = (time: number) => {
  const date = new Date(time)
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000
}

export function ConversationList({
  sheet,
  prepareTranscript,
  projects,
  sessions: allSessions,
  unconfirmed,
  loading,
  hasMore,
  loadingMore,
  onLoadMore,
  archived,
  archivedCount,
  archivedLoading,
  archivedLoadingMore,
  archivedHasMore,
  onLoadArchivedMore,
  archiveOpen,
  onArchiveOpenChange,
  counts,
  activeId,
  scope,
  onSelectScope,
  onSelect,
  onRename,
  onRestore,
  onArchive,
  onProjectSettings,
  restoringIds,
  onNewSession,
  onNewProject,
  onDeleteProject,
  renameSignal = 0,
  renameOnMount = false,
  query = '',
}: ConversationListProps) {
  const { locale, t } = useI18n()
  const now = useSessionNow()
  const [pickerOpen, setPickerOpen] = useState(false)
  const [pressed, setPressed] = useState<string>()
  const [editing, setEditing] = useState<{ id: string; value: string; initial: string } | null>(null)
  const settled = useRef<typeof editing>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const rowRefs = useRef(new Map<string, HTMLButtonElement>())
  const editingId = editing?.id
  const [handledSignal, setHandledSignal] = useState(renameOnMount ? Number.NaN : renameSignal)

  useEffect(() => {
    const input = inputRef.current
    if (editingId === undefined || !input) {return}
    input.focus()
    input.select()
  }, [editingId])

  const startEditing = (session: Session) => {
    const initial = session.title === untitled && !session.hasMessages ? '' : readablePrompt(session.title)
    setEditing({ id: session.id, value: initial, initial })
  }

  // A signal waits for its row: an archived session's row arrives with the archive's first page.
  if (handledSignal !== renameSignal) {
    const session = allSessions.find((entry) => entry.id === activeId) ?? archived.find((entry) => entry.id === activeId)
    if (session) {
      setHandledSignal(renameSignal)
      startEditing(session)
    }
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
    if (event.key === 'Enter' && event.repeat) {event.preventDefault()}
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

  const ordered = orderProjects(projects)
  const scopeProject = ordered.find((project) => project.id === scope)
  const activeScope = scopeProject?.id ?? allProjects
  const needle = query.trim().toLowerCase()
  const projectName = (id: string) => id === '.' ? t('home.workspace') : projects.find((project) => project.id === id)?.name ?? id

  const shown = allSessions.filter((session) => !session.archived)
  const labelled = activeScope === allProjects || needle !== ''
  const pendingIds = [...unconfirmed.keys()].reverse()

  const renderSessionRow = (session: Session, isArchivedRow = false) => {
    const pending = unconfirmed.get(session.id)
    const status = sessionStatus(session)
    const label = sessionLabel(pending && session.title === untitled && !session.hasMessages ? pending : session.title, session.hasMessages, t)
    const current = session.id === activeId
    const selection = current && [railStyles.current, sheet && styles.currentInSheet]
    const project = labelled ? projectName(session.project) : undefined
    const time = !pending && session.hasMessages && (current || !status) ? sessionTimePresentation(session.updatedAt, now, t, locale) : undefined
    const rowButton = (
      <Button
        block
        variant="quiet"
        data-testid="session-row"
        onPointerEnter={prepareTranscript}
        onFocus={prepareTranscript}
        data-chat-navigation=""
        data-archived={isArchivedRow ? 'true' : undefined}
        title={project ? `${label} — ${project}` : label}
        aria-description={current ? undefined : project}
        aria-keyshortcuts={isArchivedRow || pending ? undefined : 'Shift+F10 ContextMenu'}
        aria-current={current ? 'page' : undefined}
        style={[railStyles.item, styles.row, current && !!project && styles.expanded, !pending && styles.archivedRowButton, selection, pressed === session.id && styles.pressed]}
        onPointerDown={(event) => {
          if (event.isPrimary && event.pointerType === 'touch') {setPressed(session.id)}
        }}
        onPointerCancel={() => setPressed(undefined)}
        onPointerUp={() => setPressed(undefined)}
        onPointerLeave={() => setPressed(undefined)}
        ref={(node: HTMLButtonElement | null) => {
          if (node) {rowRefs.current.set(session.id, node)}
          else {rowRefs.current.delete(session.id)}
        }}
        onClick={(event) => onSelect(session.id, event.detail > 0, needle ? session.project : undefined)}
        onDoubleClick={() => startEditing(session)}
        onKeyDown={(event) => onRowKeyDown(event, session)}
      >
        <span {...props(styles.title, current && styles.currentTitle, !pending && !session.hasMessages && styles.placeholder)}>{label}</span>
        {status || pending || (current && project) || time ? (
          <span {...props(styles.meta, !current && time && styles.timeIdle)}>
            {current && project ? <span data-testid="session-project" {...props(styles.project)}>{project}</span> : null}
            {status === 'reply' && !current ? <span title={t('nav.reply')} {...props(styles.unread)}>
              <span {...props(visuallyHidden.root)}>{t('nav.reply')}</span>
            </span> : status && status !== 'running' ? <span {...props(styles.statusLabel, status === 'error' ? styles.failure : styles.attention)}>
              {t(`nav.${status}`)}
            </span> : pending ? <span {...props(styles.statusLabel)}>
              {t('nav.unconfirmed')}{pendingIds.length > 1 ? ` ${pendingIds.indexOf(session.id) + 1}` : ''}
            </span> : null}
            {time ? (
              <span data-testid="session-time" title={time.title} {...props(styles.time)}>
                {time.label}
              </span>
            ) : null}
            {status === 'running' ? <span {...props(styles.live)}><Spinner label={t('nav.running')} /></span> : null}
          </span>
        ) : null}
      </Button>
    )
    return (
      <li key={session.id}>
        {editing?.id === session.id ? (
          <div data-testid="session-row-editing" {...props(railStyles.item, styles.row, styles.editing, selection)}>
            <TextInput
              label={t('nav.sessionTitle')}
              hideLabel
              testId="session-title-input"
              placeholder={t('nav.newSession')}
              value={editing.value}
              maxLength={maxTitleLength}
              inputRef={inputRef}
              style={styles.input}
              onChange={(event) => setEditing({ ...editing, value: event.target.value })}
              onKeyDown={onInputKeyDown}
              onBlur={() => finish(true, false)}
            />
          </div>
        ) : isArchivedRow && onRestore ? (
          <div data-testid="archived-row-item" {...props(styles.archivedItem)}>
            {rowButton}
            <IconButton
              name="archive-restore"
              label={t('nav.restoreSessionNamed', { title: label })}
              title={t('nav.restoreSession')}
              data-testid="restore-archived-session"
              disabled={restoringIds?.has(session.id)}
              onClick={() => onRestore(session.id)}
            />
          </div>
        ) : pending ? rowButton : <div {...props(styles.archivedItem, defaultMarker())}>
          <Menu align="end" contextTrigger={rowButton}
            trigger={<IconButton name="more-horizontal" style={styles.actions} label={`${t('nav.sessionActions')}: ${label}`} tabIndex={-1} />}
            items={[{ label: t('nav.renameSession'), icon: 'pencil' }, { label: t('nav.archiveSession'), icon: 'archive' }]}
            onSelect={action => action === t('nav.renameSession') ? startEditing(session) : onArchive(session.id)} />
        </div>}
      </li>
    )
  }

  const pinned = (
    <div {...props(styles.pinned)}>
      <Button block variant="quiet" data-testid="new-chat" style={railStyles.item} onClick={() => onNewSession(activeScope === allProjects ? undefined : activeScope)}>
        <Icon name="plus" />
        {t('nav.newChat')}
      </Button>
      <div {...props(styles.scopeRow)}>
        <Popover
          label={t('nav.projectScope')}
          triggerTestId="scope-trigger"
          popupTestId="scope-picker"
          open={pickerOpen}
          onOpenChange={setPickerOpen}
          trigger={
            <Button block variant="quiet" aria-haspopup="dialog" style={[railStyles.item, styles.scopeButton]}>
              <Icon name="folder" tone="muted" />
              <span {...props(styles.scopeName)}>{scopeProject?.name ?? t('nav.allProjects')}</span>
              <Icon name="chevron-down" tone="muted" />
            </Button>
          }
        >
          <ScopePicker
            projects={ordered}
            counts={counts}
            scope={activeScope}
            onSelect={(next) => {
              onSelectScope(next)
              setPickerOpen(false)
            }}
            onNewProject={() => {
              setPickerOpen(false)
              onNewProject()
            }}
          />
        </Popover>
        {scopeProject && !scopeProject.isHome && scopeProject.id !== '.' && scopeProject.id !== 'platform' ? (
          <Menu
            align="end"
            triggerTestId="project-actions"
            trigger={<IconButton name="more-horizontal" label={t('nav.projectActions', { name: scopeProject.name })} />}
            items={[
              ...(onProjectSettings ? [{ label: t('settings.project'), icon: 'sliders' as const }] : []),
              { label: t('nav.deleteProject'), tone: 'danger', icon: 'trash' },
            ]}
            onSelect={action => action === t('settings.project') ? onProjectSettings?.(scopeProject) : onDeleteProject(scopeProject)}
          />
        ) : null}
      </div>
    </div>
  )
  const today = now && localDay(now)
  const group = (time: number) => {
    if (today === undefined || needle) {return ''}
    const age = today - localDay(time)
    if (age < 1) {return t('nav.today')}
    if (age === 1) {return t('nav.yesterday')}
    if (age <= 7) {return t('nav.week')}
    if (age <= 30) {return t('nav.month')}
    if (age > 365) {return t('nav.older')}
    return sessionMonth(time, locale)
  }
  const groups = shown.map(session => group(session.updatedAt))
  const live = (
    <div {...props(styles.column)}>
      <LoadingStatus loading={loading} label={t('nav.loadingSessions')} />
      {loading ? <LoadingSkeleton kind="sessions" /> : shown.length > 0 ? (
        <ul data-testid="session-list" {...props(styles.list)}>
          {shown.flatMap((session, index) => {
            const label = groups[index]
            const row = renderSessionRow(session)
            return label && label !== groups[index - 1]
              ? [<li key={`group:${session.id}`} {...props(styles.day)}>{label}</li>, row] : [row]
          })}
          {hasMore ? <LoadMore onVisible={onLoadMore} loading={loadingMore} /> : null}
        </ul>
      ) : (
        <p role={needle ? 'status' : undefined} {...props(styles.empty, styles.listEmpty)}>
          {needle ? t('nav.noMatchingSessions') : t('nav.noSessions')}
        </p>
      )}
    </div>
  )

  return (
    <div data-testid="conversation-list" {...props(styles.column, styles.root)}>
      {pinned}
      <SessionScroll sheet={sheet}>{live}</SessionScroll>
      {archivedCount > 0 ? (
        <section data-testid="archived-section" {...props(styles.archiveSection)}>
          <Button
            block
            variant="quiet"
            data-testid="archived-toggle"
            style={[railStyles.item, styles.archiveToggle]}
            aria-expanded={archiveOpen}
            onClick={() => onArchiveOpenChange(!archiveOpen)}
          >
            <Icon name="archive" tone="muted" />
            <span {...props(styles.scopeName)}>{t('nav.archived', { count: archivedCount })}</span>
            <span aria-hidden="true" {...props(styles.archiveChevron, archiveOpen && styles.archiveChevronOpen)}>
              <Icon name="chevron-down" tone="muted" />
            </span>
          </Button>
          {archiveOpen ? (
            <SessionScroll sheet={sheet} archived>
              {archivedLoading && archived.length === 0 ? <LoadingSkeleton kind="sessions" /> : archived.length > 0 ? (
                <ul data-testid="archived-session-list" {...props(styles.list)}>
                  {archived.map((session) => renderSessionRow(session, true))}
                  {archivedHasMore ? <LoadMore onVisible={onLoadArchivedMore} loading={archivedLoadingMore} /> : null}
                </ul>
              ) : (
                <p {...props(styles.empty, styles.listEmpty)}>{t('nav.noMatchingSessions')}</p>
              )}
            </SessionScroll>
          ) : null}
        </section>
      ) : null}
    </div>
  )
}
