import { Button, Dialog, Icon, IconButton, Menu, Sheet, TextInput, visuallyHidden } from '@bangent/ui'
import { border, breakpoint, color, size, space, type } from '@bangent/ui/tokens.stylex'
import type { ModelsAnswer, ModelRef, PiCommandInfo, Project, ProjectList } from '@bangent/sdk';
import { create, props } from '@stylexjs/stylex'
import { useNavigate } from '@tanstack/react-router'
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { FormEvent } from 'react';
import { api } from '../api'
import { BrandMark } from '../brand-mark'
import { page } from '../page-styles'
import { cached, forget, peek } from '../request-cache'
import { warn } from '../warn'
import { askId, AskStack } from './asks';
import type { Ask, AskAnswer } from './asks';
import { oversizeMessage } from './attachments-client'
import { Composer } from './composer';
import type { PiChoices } from './composer';
import type { BuiltinCommand } from './composer-model';
import { ConversationList, orderProjects, sessionLabel } from './conversation-list'
import { FileIndex } from './file-index'
import { FilePanel, PreviewContext } from './file-preview';
import type { PreviewTarget } from './file-preview';
import { ShareSessionDialog } from './share-session-dialog'
import { MessageList } from './message-list'
import { ThemeToggle, useTheme } from './theme-toggle'
import { useSession } from './use-session'
import { useSubmissions } from './use-submissions'
import { useSessionList } from './use-session-list'

const choicesOf = (models: ModelsAnswer, commands: ReadonlyArray<PiCommandInfo>): PiChoices => ({
  models: models.models,
  thinkingLevels: models.thinkingLevels,
  commands: commands.map((command) => command.name),
})

const styles = create({
  shell: {
    position: 'relative',
    display: 'grid',
    gridTemplateColumns: { default: `${size.sessionRail} minmax(0, 1fr)`, [breakpoint.stack]: 'minmax(0, 1fr)' },
    gridTemplateRows: 'minmax(0, 1fr)',
    boxSizing: 'border-box',
    height: '100dvh',
    paddingBlockStart: 'env(safe-area-inset-top)',
    paddingInlineStart: 'env(safe-area-inset-left)',
    paddingInlineEnd: 'env(safe-area-inset-right)',
    overflow: 'hidden',
  },
  shellCollapsed: {
    gridTemplateColumns: 'minmax(0, 1fr)',
  },
  previewColumns: { gridTemplateColumns: `${size.sessionRail} minmax(0, 1fr) minmax(0, 1fr)` },
  previewCollapsed: { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' },
  sidebar: {
    display: { default: 'flex', [breakpoint.stack]: 'none' },
    flexDirection: 'column',
    gap: space.xl,
    minWidth: 0,
    minHeight: 0,
    overflow: 'hidden',
    paddingBlock: space.xl,
    paddingInline: space.lg,
    borderInlineEndWidth: border.hairline,
    borderInlineEndStyle: 'solid',
    borderInlineEndColor: color.hairline,
  },
  sidebarHeader: {
    display: 'flex',
    alignItems: 'center',
    gap: space.xs,
    minWidth: 0,
  },
  brand: {
    display: 'flex',
    alignItems: 'center',
    flexGrow: 1,
    gap: space.md,
    minWidth: 0,
    margin: 0,
    fontSize: type.headingSize,
    lineHeight: type.headingLineHeight,
    letterSpacing: type.headingTracking,
    fontWeight: type.headingWeight,
  },
  brandName: {
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  dialogForm: {
    display: 'flex',
    flexDirection: 'column',
    gap: space.md,
  },
  dialogActions: {
    display: 'flex',
    justifyContent: 'flex-end',
    gap: space.sm,
    paddingTop: space.xs,
  },
  sessions: {
    display: 'flex',
    flexDirection: 'column',
    flexGrow: 1,
    gap: space.sm,
    minWidth: 0,
    minHeight: 0,
    overflowY: 'auto',
    overscrollBehavior: 'contain',
  },
  globalActions: {
    display: 'flex',
    alignItems: 'center',
    flexShrink: 0,
    gap: space.xs,
    minWidth: 0,
  },
  settingsButton: {
    flexGrow: 1,
    justifyContent: 'flex-start',
    minWidth: 0,
  },
  main: {
    display: 'flex',
    flexDirection: 'column',
    minWidth: 0,
    minHeight: 0,
    backgroundColor: color.surface,
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    flexShrink: 0,
    gap: space.sm,
    paddingBlock: { default: space.lg, [breakpoint.compact]: space.sm },
  },
  title: {
    flexGrow: 1,
    minWidth: 0,
    margin: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontSize: type.headingSize,
    lineHeight: type.headingLineHeight,
    letterSpacing: type.headingTracking,
    fontWeight: type.headingWeight,
  },
  mobileOnly: {
    display: { default: 'none', [breakpoint.stack]: 'flex' },
  },
  desktopOnly: {
    display: { default: 'flex', [breakpoint.stack]: 'none' },
  },
  actions: {
    display: 'flex',
    alignItems: 'center',
    flexShrink: 0,
    marginInlineStart: 'auto',
    gap: space.xs,
  },
  scroll: {
    flexGrow: 1,
    minWidth: 0,
    minHeight: 0,
    overflowX: 'hidden',
    overflowY: 'auto',
    overscrollBehavior: 'contain',
  },
  emptyScroll: { display: 'none' },
  messages: {
    display: 'flex',
    flexDirection: 'column',
    gap: space.xl,
    paddingBlock: space.xl,
  },
  entryTitle: {
    display: 'flex',
    alignItems: 'center',
    gap: space.md,
    margin: 0,
    marginBlockEnd: space.xl,
    fontSize: { default: type.displaySize, [breakpoint.compact]: type.titleSize },
    lineHeight: type.displayLineHeight,
    letterSpacing: type.displayTracking,
    fontWeight: type.displayWeight,
  },
  entryLabel: {
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  entryFooter: {
    marginBlockStart: 'auto',
    marginBlockEnd: { default: 'auto', [breakpoint.stack]: 0 },
  },
  footer: {
    flexShrink: 0,
    paddingBottom: `max(${space.lg}, env(safe-area-inset-bottom))`,
  },
  writingArea: {
    paddingBlockStart: space.sm,
  },
  projectBar: {
    display: 'flex',
    alignItems: 'center',
    paddingBottom: space.xs,
  },
  projectPicker: {
    minHeight: 0,
    paddingBlock: space.xs,
    paddingInline: space.sm,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink2,
  },
  status: {
    display: 'flex',
    alignItems: 'center',
    gap: space.md,
    minWidth: 0,
    paddingBlock: { default: 0, ':not(:empty)': space.sm },
  },
  error: {
    minWidth: 0,
    overflowWrap: 'anywhere',
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.bad,
  },
  notice: {
    minWidth: 0,
    margin: 0,
    overflowWrap: 'anywhere',
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink2,
  },
  footerLines: {
    display: 'flex',
    flexDirection: 'column',
    gap: space.xs,
    minWidth: 0,
    paddingBlock: { default: 0, ':not(:empty)': space.sm },
  },
  widget: {
    margin: 0,
    minWidth: 0,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    lineHeight: type.monoLineHeight,
    color: color.ink2,
  },
  statuses: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: space.md,
    minWidth: 0,
    fontFamily: type.monoFont,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink3,
  },
})


function isHtmlElement(element: Element | null): element is HTMLElement {
  return element?.namespaceURI === 'http://www.w3.org/1999/xhtml'
}

const stackQuery = breakpoint.stack.replace(/^@media\s+/, '')

function subscribeStack(onChange: () => void): () => void {
  const media = window.matchMedia(stackQuery)
  media.addEventListener('change', onChange)
  return () => media.removeEventListener('change', onChange)
}

/** Whether the layout is stacked (mobile); undefined while server-rendered and hydrating. */
function useStacked(): boolean | undefined {
  return useSyncExternalStore(
    subscribeStack,
    () => window.matchMedia(stackQuery).matches,
    () => undefined,
  )
}

const sessionActions = { rename: 'Rename session', delete: 'Delete session' } as const

/** Keeps the scroll container pinned to the bottom while the reader is already there. */
function useStickToBottom(messages: unknown, streaming: unknown, bash: unknown, asks: number, pending: number) {
  const ref = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  useEffect(() => {
    const node = ref.current
    if (node && pinned.current) {node.scrollTop = node.scrollHeight}
  }, [messages, streaming, bash, asks, pending])
  const onScroll = () => {
    const node = ref.current
    if (node) {pinned.current = node.scrollHeight - node.scrollTop - node.clientHeight < node.clientHeight / 4}
  }
  useEffect(() => {
    const node = ref.current
    if (!node) {return}
    const observer = new ResizeObserver(() => {
      if (pinned.current) {node.scrollTop = node.scrollHeight}
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  return { ref, onScroll }
}

/** Saves the draft a moment after it changes, and at once when the page goes away. */
function useDraftSave(sessionId: string | undefined, draft: string, loaded: boolean, serverDraft: string | undefined) {
  const saved = useRef<{ id: string; draft: string } | undefined>(undefined)
  const latest = useRef({ sessionId, draft, loaded })
  useLayoutEffect(() => {
    latest.current = { sessionId, draft, loaded }
  }, [sessionId, draft, loaded])
  const flush = (keepalive = false) => {
    const { sessionId: id, draft: text, loaded: ready } = latest.current
    if (!ready || id === undefined || (saved.current?.id === id && saved.current.draft === text)) {return}
    saved.current = { id, draft: text }
    void api.sessions.saveDraft(id, text, { keepalive }).catch((error: unknown) => warn('Saving the draft failed', error))
  }
  const readServerDraft = useEffectEvent(() => serverDraft)
  useEffect(() => {
    if (!loaded || sessionId === undefined) {return}
    if (saved.current === undefined || saved.current.id !== sessionId) {
      saved.current = { id: sessionId, draft: readServerDraft() ?? '' }
    }
    const timer = setTimeout(() => flush(), 400)
    return () => clearTimeout(timer)
  }, [sessionId, draft, loaded])
  useEffect(() => {
    const onHide = () => flush(true)
    window.addEventListener('pagehide', onHide)
    return () => window.removeEventListener('pagehide', onHide)
  }, [])
  return { flush }
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

function DeleteProjectDialog({ project, close, removed }: { project: Project; close: () => void; removed: () => void }) {
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const zh = navigator.language.startsWith('zh')
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy || name !== project.name || project.id === '.' || project.id === 'platform') {return}
    setBusy(true)
    setError('')
    try {
      await api.deleteProject(project.id)
    } catch (error_) {
      setBusy(false)
      setError(message(error_))
      return
    }
    removed()
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) {close()} }}
      title={zh ? `删除项目 ${project.name}？` : `Delete project ${project.name}?`}
      description={zh ? '这会永久删除项目文件和所有会话。' : 'This permanently deletes the project files and all its sessions.'}>
      <form onSubmit={(event) => void submit(event)} {...props(styles.dialogForm)}>
        <TextInput label={zh ? `输入 ${project.name} 以确认` : `Type ${project.name} to confirm`} autoFocus autoComplete="off" value={name}
          disabled={busy} onChange={(event) => setName(event.target.value)} />
        {error ? <p role="alert" {...props(styles.error)}>{error}</p> : null}
        <div {...props(styles.dialogActions)}>
          <Button type="button" disabled={busy} onClick={close}>{zh ? '取消' : 'Cancel'}</Button>
          <Button type="submit" variant="fill" disabled={busy || name !== project.name}>{zh ? '永久删除' : 'Delete permanently'}</Button>
        </div>
      </form>
    </Dialog>
  )
}

export function ChatPage({ sessionId: routeId }: { sessionId?: string }) {
  const navigate = useNavigate()
  const [creating, setCreating] = useState<{ project: string; id?: string; error?: string } | null>(null)
  const creation = useRef(0)
  const sessionId = creating && creating.id !== routeId ? undefined : routeId
  const { sessions, rename } = useSessionList(routeId !== undefined)
  const [projects, setProjects] = useState<ReadonlyArray<Project>>(() => peek<ProjectList>('projects')?.projects ?? [])
  const [sheetOpen, setSheetOpen] = useState(false)
  /** The file panel: closed, open on the file list (`target` null), or open on one file. */
  const [preview, setPreview] = useState<{ target: PreviewTarget | null } | null>(null)
  const trigger = useRef<HTMLElement | null>(null)
  const openPreview = (target: PreviewTarget | null) => {
    const active = document.activeElement
    trigger.current = isHtmlElement(active) ? active : null
    setPreview({ target })
  }
  const closePreview = () => {
    setPreview(null)
    requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }))
  }
  const [collapsed, setCollapsed] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [sheetQuery, setSheetQuery] = useState('')
  const [sharingId, setSharingId] = useState<string>()
  const [renameSignal, setRenameSignal] = useState(0)
  const [sheetRename, setSheetRename] = useState(false)
  const [draft, setDraft] = useState('')
  const [draftFor, setDraftFor] = useState<string | undefined>(undefined)
  const [localAsks, setLocalAsks] = useState<ReadonlyArray<Ask>>([])
  const [announcement, setAnnouncement] = useState('')
  const [attachments, setAttachments] = useState<ReadonlyArray<File>>([])
  const [composerError, setComposerError] = useState<string | undefined>(undefined)
  const [deleteTarget, setDeleteTarget] = useState<Project | null>(null)
  const [newProjectOpen, setNewProjectOpen] = useState(false)
  const [projectName, setProjectName] = useState('')
  const [projectError, setProjectError] = useState<string | undefined>(undefined)
  const [creatingProject, setCreatingProject] = useState(false)
  const [choices, setChoices] = useState<PiChoices | null | undefined>(undefined)
  const [hiddenNotices, setHiddenNotices] = useState<ReadonlySet<string>>(new Set())
  const theme = useTheme()
  const stacked = useStacked()
  const activeId = sessionId ?? ''
  const sessionRef = useRef(sessionId)
  useLayoutEffect(() => { sessionRef.current = sessionId }, [sessionId])
  const rememberedChoices = useMemo(() => {
    if (sessionId === undefined) {return undefined}
    const models = peek<ModelsAnswer>(`session:${sessionId}:models`)
    const commands = peek<ReadonlyArray<PiCommandInfo>>(`session:${sessionId}:commands`)
    return models && commands ? choicesOf(models, commands) : undefined
  }, [sessionId])

  const goTo = (id: string, replace = false) => navigate({ to: '/s/$sessionId', params: { sessionId: id }, replace })

  const { load, reload, history } = useSession(sessionId, { onMoved: (id) => void goTo(id, true) })
  const ready = load.status === 'ready' && load.snapshot.session.id === sessionId
  const view = ready ? load.view : undefined
  const snapshot = ready ? load.snapshot : undefined
  const transcript = view ?? history
  const { pending, submit } = useSubmissions(sessionId, view?.promptReceipts, snapshot?.cursor === null ? reload : undefined)
  const fileIndex = useMemo(() => (sessionId ? new FileIndex((paths) => api.sessions.checkFiles(sessionId, paths)) : undefined), [sessionId])
  const cwd = snapshot?.session.cwd
  const previewContext = useMemo(
    () => (cwd !== undefined && fileIndex ? { cwd, files: fileIndex, open: openPreview } : null),
    [cwd, fileIndex],
  )
  const loaded = ready && draftFor === sessionId
  const draftSave = useDraftSave(sessionId, draft, loaded, snapshot?.draft)

  useEffect(() => {
    void cached('projects', () => api.projects(), 300_000)
      .then((list) => setProjects(list.projects))
      .catch((error: unknown) => warn('Listing projects failed', error))
  }, [])

  const navigateFromEffect = useEffectEvent(goTo)
  const [previousRoute, setPreviousRoute] = useState(routeId)
  if (previousRoute !== routeId) {
    setPreviousRoute(routeId)
    setChoices(undefined)
    setSharingId(undefined)
    if (!creating) {setAttachments([])}
    setPreview(null)
    setComposerError(undefined)
  }
  useEffect(() => {
    let cancelled = false
    if (routeId === undefined) {
      void (async () => {
        const list = await api.sessions.list()
        if (cancelled) {return}
        const target = list.find((entry) => !entry.archived && entry.hasMessages) ?? (await api.sessions.create())
        if (!cancelled) {await navigateFromEffect(target.id, true)}
      })().catch((error: unknown) => warn('Loading sessions failed', error))
    }
    return () => {
      cancelled = true
    }
  }, [routeId])

  const recoverMissingSession = useEffectEvent(() => {
    if (!sessionId) {return}
    void (async () => {
      const list = await api.sessions.list()
      const fallback = list.find((entry) => !entry.archived && entry.hasMessages && entry.id !== sessionId) ?? (await api.sessions.create())
      await goTo(fallback.id, true)
    })().catch((error: unknown) => warn('Opening another session failed', error))
  })
  useEffect(() => {
    if (load.status === 'missing') {recoverMissingSession()}
  }, [load.status])

  if (snapshot && draftFor !== snapshot.session.id) {
    if (creating?.id === snapshot.session.id) {setCreating(null)}
    else {setDraft(snapshot.draft)}
    setDraftFor(snapshot.session.id)
    setHiddenNotices(new Set(snapshot.view.notices.map((notice) => notice.id)))
  }

  const editorText = view?.editorText
  const [previousEditorId, setPreviousEditorId] = useState<string>()
  if (previousEditorId !== editorText?.id) {
    setPreviousEditorId(editorText?.id)
    if (editorText) {setDraft(editorText.text)}
  }

  const running = view?.running ?? false
  const recheckFiles = useEffectEvent(() => fileIndex?.recheck())
  useEffect(() => {
    if (!running) {recheckFiles()}
  }, [running])

  const trust = snapshot?.trust
  const dialogs = view?.dialogs
  const asks: Array<Ask> = useMemo(
    () => [
      ...(trust ? [{ kind: 'trust' as const, question: trust }] : []),
      ...(dialogs ?? []).map((dialog) => ({ kind: 'dialog' as const, dialog })),
      ...localAsks,
    ],
    [trust, dialogs, localAsks],
  )
  const { ref: scrollRef, onScroll } = useStickToBottom(transcript?.messages, view?.streaming, view?.bash, asks.length, pending.length)
  const hasMessages = pending.length > 0 || (transcript?.messages.some((entry) => entry.role !== 'system') ?? false) || Boolean(view?.streaming || view?.bash)
  const firstPrompt = (ready || !!creating) && !hasMessages && asks.length === 0
  const visibleSessions = sessions.filter((session) => session.archived || session.hasMessages || session.id === activeId)
  const activeSession = sessions.find((session) => session.id === activeId)
  const shareAction = globalThis.navigator?.language?.startsWith('zh') ? '分享会话' : 'Share session'
  const archiveAction = (activeSession ?? snapshot?.session)?.archived ? 'Restore session' : 'Archive session'
  const activeTitle = activeSession?.title ?? snapshot?.session.title ?? ''
  const activeLabel = creating ? 'New session' : activeSession ? sessionLabel(activeSession.title, activeSession.hasMessages) : snapshot ? sessionLabel(snapshot.session.title, hasMessages) : ''
  useEffect(() => {
    document.title = activeLabel === '' ? 'bangent' : `${activeLabel} · bangent`
  }, [activeLabel])
  const currentProject = creating?.project ?? snapshot?.session.project ?? '.'
  const orderedProjects = useMemo(() => orderProjects(projects), [projects])
  const activeProject = projects.find((project) => project.id === currentProject)
  const newProjectAction = 'New project…'

  const selectSession = (id: string) => {
    if (creating) {
      creation.current++
      setCreating(null)
      setAttachments([])
      setDraftFor(undefined)
    }
    if (id !== activeId) {
      draftSave.flush()
      void goTo(id)
    }
    setSheetOpen(false)
  }

  const newSession = async (project?: string) => {
    const target = project ?? currentProject
    const attempt = ++creation.current
    draftSave.flush()
    if (!creating?.error || target !== creating.project) {
      setDraft('')
      setAttachments([])
    }
    setDraftFor(undefined)
    setLocalAsks([])
    setPreview(null)
    setChoices(undefined)
    setSheetOpen(false)
    setComposerError(undefined)
    setCreating({ project: target })
    try {
      const session = await api.sessions.create(target === '.' ? {} : { project: target })
      if (creation.current !== attempt) {return}
      setCreating({ project: target, id: session.id })
      await goTo(session.id)
    } catch (error) {
      if (creation.current === attempt) {setCreating({ project: target, error: message(error) })}
    }
  }

  const switchProject = async (project: string) => {
    if (sessionId === undefined || hasMessages) {return}
    setComposerError(undefined)
    draftSave.flush()
    try {
      await api.sessions.setProject(sessionId, project)
      forget(`session:${sessionId}:`)
      setChoices(undefined)
      reload()
    } catch (error) {
      setComposerError(message(error))
    }
  }

  const openNewProject = () => {
    setProjectName('')
    setProjectError(undefined)
    setNewProjectOpen(true)
  }

  const createProject = async (event: FormEvent) => {
    event.preventDefault()
    const trimmed = projectName.trim()
    if (trimmed === '') {
      setProjectError('Enter a project name.')
      return
    }
    setCreatingProject(true)
    setProjectError(undefined)
    try {
      const created = await api.createProject({ name: trimmed })
      forget('projects')
      setProjects((current) => [...current.filter((entry) => entry.id !== created.id), created].sort((a, b) => a.name.localeCompare(b.name)))
      setNewProjectOpen(false)
      setProjectName('')
      if (ready && !hasMessages && sessionId !== undefined) {await switchProject(created.id)}
      else {await newSession(created.id)}
    } catch (error) {
      setProjectError(message(error))
    } finally {
      setCreatingProject(false)
    }
  }

  const deleteSession = async (id: string) => {
    await api.sessions.delete(id)
    forget(`session:${id}:`)
    const remaining = sessions.filter((session) => session.id !== id)
    if (id !== activeId) {return}
    const next = remaining.find((session) => !session.archived && session.hasMessages)
    if (next) {return selectSession(next.id)}
    await newSession(currentProject !== '.' ? currentProject : undefined)
  }

  const loadChoices = () => {
    if (sessionId === undefined || !ready || snapshot?.cursor === null) {return}
    const id = sessionId
    const modelsKey = `session:${id}:models`
    const commandsKey = `session:${id}:commands`
    void Promise.all([
      cached(modelsKey, () => api.sessions.models(id), 60_000),
      cached(commandsKey, () => api.sessions.commands(id), 60_000),
    ])
      .then(([models, commands]) => {
        if (sessionRef.current !== id) {return}
        setChoices(choicesOf(models, commands))
      })
      .catch((error: unknown) => {
        warn('Asking Pi for its models and commands failed', error)
        if (sessionRef.current === id) {setChoices(null)}
      })
  }

  const refreshChoices = useEffectEvent(loadChoices)
  const piUp = ready && snapshot?.cursor !== null
  useEffect(() => {
    if (piUp) {refreshChoices()}
  }, [piUp, sessionId])

  const answer = (ask: Ask, reply: AskAnswer) => {
    if (sessionId === undefined) {return}
    const id = sessionId
    setAnnouncement(reply.kind === 'confirm' ? (reply.confirmed ? 'Confirmed' : 'Cancelled') : 'Answered')
    if (ask.kind === 'dialog' && reply.kind === 'dialog') {
      void api.sessions.answer(id, ask.dialog.id, reply.answer).catch((error: unknown) => warn('Answering the dialog failed', error))
      return
    }
    if (ask.kind === 'trust' && reply.kind === 'trust') {
      void api.sessions
        .trust(id, reply.choice)
        .then(reload)
        .catch((error: unknown) => setComposerError(message(error)))
      return
    }
    setLocalAsks((current) => current.filter((entry) => askId(entry) !== askId(ask)))
    if (ask.kind === 'confirm' && reply.kind === 'confirm' && reply.confirmed && ask.id.startsWith('delete:')) {
      void deleteSession(ask.id.slice('delete:'.length)).catch((error: unknown) => warn('Deleting the session failed', error))
    }
    if (ask.kind === 'pick' && reply.kind === 'pick' && reply.value !== undefined) {
      void api.sessions
        .fork(id, reply.value)
        .then((session) => void goTo(session.id))
        .catch((error: unknown) => setComposerError(message(error)))
    }
  }

  const ask = (next: Ask) => {
    setSheetOpen(false)
    setLocalAsks((current) => [...current.filter((entry) => askId(entry) !== askId(next)), next])
  }

  const askDelete = () => ask({ kind: 'confirm', id: `delete:${activeId}`, question: 'Delete this session?', detail: activeTitle, confirm: 'Delete' })

  const failed = (error: unknown) => setComposerError(message(error))
  const runCommand = (command: BuiltinCommand) => {
    if (sessionId === undefined) {return}
    const id = sessionId
    switch (command) {
      case 'compact':
        return void api.sessions.compact(id).catch(failed)
      case 'clone':
        return void api.sessions
          .clone(id)
          .then((session) => void goTo(session.id))
          .catch(failed)
      case 'new':
        return void newSession().catch(failed)
      case 'fork':
        return void api.sessions
          .forkPoints(id)
          .then((points) => {
            if (points.length === 0) {return setComposerError('There is no earlier prompt to fork from.')}
            ask({ kind: 'pick', id: `fork:${id}`, question: 'Fork from which prompt?', options: points.map((point) => ({ value: point.entryId, label: (point.text.split('\n', 1)[0] ?? '').slice(0, 120) })) })
          })
          .catch(failed)
      case 'model':
      case 'thinking':
        return
    }
  }

  const changeModel = (model: ModelRef) => {
    if (sessionId === undefined) {return}
    void api.sessions
      .setModel(sessionId, model)
      .then(loadChoices)
      .catch((error: unknown) => setComposerError(message(error)))
  }

  const changeThinking = (level: string) => {
    if (sessionId === undefined) {return}
    void api.sessions.setThinkingLevel(sessionId, level).catch((error: unknown) => setComposerError(message(error)))
  }

  const send = (behavior?: 'followUp') => {
    const text = draft.trim()
    if ((!text && attachments.length === 0) || !loaded || !sessionId) {return}
    const oversize = attachments.map(oversizeMessage).find(Boolean)
    if (oversize) {return setComposerError(oversize)}
    setHiddenNotices(new Set(view?.notices.map((notice) => notice.id)))
    setComposerError(undefined)
    setDraft('')
    setAttachments([])
    void submit({ id: crypto.randomUUID(), session: sessionId, text, files: attachments, behavior })
  }

  const stop = () => {
    if (sessionId !== undefined) {void api.sessions.abort(sessionId).catch((error: unknown) => warn('Stopping failed', error))}
  }

  if (!sheetOpen && (sheetRename || sheetQuery !== '')) {
    setSheetRename(false)
    setSheetQuery('')
  }

  const closeSearch = () => {
    setSearchOpen(false)
    setQuery('')
  }

  const startRename = () => {
    if (window.matchMedia(stackQuery).matches) {
      setSheetRename(true)
      setSheetOpen(true)
    } else {setRenameSignal((count) => count + 1)}
  }

  const renameSession = (id: string, title: string) =>
    void rename(id, title).catch((error: unknown) => setComposerError(message(error)))

  const openSettings = () => void navigate({ to: '/settings' })

  /** Settings and the theme belong to no session: they sit at the foot of the rail. */
  const globalActions = (settingsTestId: string) => (
    <div data-testid="sidebar-footer" {...props(styles.globalActions)}>
      <Button variant="quiet" data-testid={settingsTestId} style={styles.settingsButton} onClick={openSettings}>
        <Icon name="sliders" tone="muted" />
        Settings
      </Button>
      <ThemeToggle {...theme} />
    </div>
  )

  const list = (filter: string, renameOnMount = false) => (
    <ConversationList
      projects={projects}
      sessions={visibleSessions}
      query={filter}
      renameSignal={renameSignal}
      renameOnMount={renameOnMount}
      activeId={activeId}
      activeProject={currentProject}
      onSelect={selectSession}
      onRename={renameSession}
      onNewSession={(project) => void newSession(project).catch((error: unknown) => warn('Creating a session failed', error))}
      onNewProject={openNewProject}
      onDeleteProject={(project) => {
        setSheetOpen(false)
        setDeleteTarget(project)
      }}
    />
  )

  const notices = (view?.notices ?? []).filter((notice) => !hiddenNotices.has(notice.id))
  const hostError = view?.host.status === 'exited' ? view.host.error : undefined
  const widgets = Object.entries(view?.widgets ?? {})
  const statuses = Object.entries(view?.statuses ?? {})

  return (
    <div data-testid="chat-page" {...props(styles.shell, collapsed && styles.shellCollapsed, preview && stacked === false && (collapsed ? styles.previewCollapsed : styles.previewColumns))}>
      {collapsed ? null : (
        <aside {...props(styles.sidebar)}>
          <div {...props(styles.sidebarHeader)}>
            <p {...props(styles.brand)}>
              <BrandMark />
              bangent
            </p>
            <IconButton
              label="Search sessions"
              name="search"
              aria-pressed={searchOpen}
              active={searchOpen}
              onClick={() => (searchOpen ? closeSearch() : setSearchOpen(true))}
            />
            <IconButton label="Collapse sidebar" name="panel-left" onClick={() => setCollapsed(true)} />
          </div>
          <nav aria-label="Projects" {...props(styles.sessions)}>
            {searchOpen ? (
              <TextInput
                label="Search sessions"
                hideLabel
                placeholder="Search sessions"
                testId="session-search"
                autoFocus
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {closeSearch()}
                }}
              />
            ) : null}
            {list(query)}
          </nav>
          {globalActions('open-settings')}
        </aside>
      )}

      <main aria-busy={!ready} {...props(styles.main)}>
        <header {...props(page.column, styles.header)}>
          <div {...props(styles.mobileOnly)}>
            <Sheet
              side="start"
              trigger={<IconButton name="panel-left" size={20} label="Open sessions" />}
              title="Sessions"
              closeLabel="Close"
              open={sheetOpen}
              onOpenChange={setSheetOpen}
              testIds={{ trigger: 'sessions-trigger', popup: 'sessions-sheet', close: 'sessions-close' }}
              footer={globalActions('open-settings-sheet')}
            >
              <TextInput label="Search sessions" hideLabel placeholder="Search sessions" value={sheetQuery} onChange={(event) => setSheetQuery(event.target.value)} />
              {list(sheetQuery, sheetRename)}
            </Sheet>
          </div>
          {collapsed ? (
            <div {...props(styles.desktopOnly)}>
              <IconButton label="Expand sidebar" name="panel-left" onClick={() => setCollapsed(false)} />
            </div>
          ) : null}
          {firstPrompt ? (
            <span {...props(styles.brand)}>
              <span title={activeProject?.path ?? activeLabel} {...props(styles.brandName)}>
                {activeProject?.name ?? 'bangent'}
              </span>
            </span>
          ) : (
            <h1 title={activeLabel} {...props(styles.title)}>
              {activeLabel}
            </h1>
          )}
          <div {...props(styles.actions)}>
            {ready ? (
              <IconButton
                name="panel-right"
                label={preview ? 'Close files' : 'Open files'}
                aria-expanded={preview !== null}
                active={preview !== null}
                onClick={() => (preview ? closePreview() : openPreview(null))}
              />
            ) : null}
            {ready ? <Menu
              align="end"
              triggerTestId="session-actions"
              trigger={<IconButton label="Session actions" name="more-horizontal" />}
              items={[shareAction, sessionActions.rename, archiveAction, { label: sessionActions.delete, tone: 'danger' }]}
              onSelect={(item) => {
                if (item === shareAction) {setSharingId(activeId)}
                else if (item === sessionActions.rename) {startRename()}
                else if (item === archiveAction) {void api.sessions.setArchived(activeId, archiveAction === 'Archive session').catch((error: unknown) => setComposerError(message(error)))}
                else if (item === sessionActions.delete) {askDelete()}
              }}
            /> : null}
          </div>
        </header>

        <div ref={scrollRef} onScroll={onScroll} {...props(styles.scroll, firstPrompt && styles.emptyScroll)}>
          {transcript && hasMessages ? (
            <div {...props(page.column, styles.messages)}>
              <PreviewContext value={previewContext}><MessageList view={transcript} pending={pending} retry={(item) => void submit(item)} /></PreviewContext>
            </div>
          ) : null}
        </div>
        <p data-testid="ask-live" role="status" aria-live="polite" {...props(visuallyHidden.root)}>
          {announcement}
        </p>

        <footer {...props(page.column, styles.footer, firstPrompt && styles.entryFooter)}>
          {firstPrompt ? (
            <h1 data-testid="empty-state" {...props(styles.entryTitle)}>
              <BrandMark />
              <span title={activeLabel} {...props(styles.entryLabel)}>
                {activeLabel}
              </span>
            </h1>
          ) : null}
          <div {...props(styles.writingArea)}>
            {ready && !hasMessages && orderedProjects.length > 0 ? (
              <div {...props(styles.projectBar)}>
                <Menu
                  triggerTestId="project-picker"
                  trigger={
                    <Button variant="quiet" style={styles.projectPicker}>
                      <Icon name="folder" tone="inherit" />
                      <span>{activeProject?.name ?? currentProject}</span>
                      <Icon name="chevron-down" />
                    </Button>
                  }
                  items={[...orderedProjects.map((project) => project.name), { separator: true }, newProjectAction]}
                  onSelect={(item) => {
                    if (item === newProjectAction) {return openNewProject()}
                    const target = orderedProjects.find((project) => project.name === item)
                    if (target && target.id !== currentProject) {void switchProject(target.id)}
                  }}
                />
              </div>
            ) : null}
            <AskStack asks={asks} onAnswer={answer} />
            <div data-testid="chat-status" role={hostError || notices.some((notice) => notice.kind === 'error') ? 'alert' : 'status'} {...props(styles.footerLines)}>
              {hostError ? (
                <div {...props(styles.status)}>
                  <span {...props(styles.error)}>{hostError}</span>
                  <Button data-testid="restart-pi" onClick={reload}>
                    <Icon name="rotate-ccw" />
                    Restart
                  </Button>
                </div>
              ) : null}
              {view?.retry ? (
                <p {...props(styles.notice)}>
                  Retrying {view.retry.attempt}/{view.retry.maxAttempts}: {view.retry.errorMessage}
                </p>
              ) : null}
              {view?.compacting ? <p {...props(styles.notice)}>Compacting…</p> : null}
              {view && view.queue.steering.length + view.queue.followUp.length > 0 ? (
                <p data-testid="queued" {...props(styles.notice)}>
                  Queued: {[...view.queue.steering, ...view.queue.followUp].join(' · ')}
                </p>
              ) : null}
              {notices.map((notice) => (
                <p key={notice.id} data-testid="notice" {...props(notice.kind === 'error' ? styles.error : styles.notice)}>
                  {notice.message}
                </p>
              ))}
              {widgets
                .filter(([, widget]) => widget.placement === 'aboveEditor')
                .map(([key, widget]) => (
                  <pre key={key} data-testid="widget" {...props(styles.widget)}>
                    {widget.lines.join('\n')}
                  </pre>
                ))}
            </div>
            {creating?.error ? <div role="alert" {...props(styles.status)}>{creating.error}<Button onClick={() => void newSession(creating.project)}>{navigator.language.startsWith('zh') ? '重试' : 'Retry'}</Button></div> : null}
            <Composer
              sessionId={sessionId}
              sendDisabled={!loaded || pending.some((item) => !item.error)}
              focusOnCreate={!!creating}
              attachments={attachments}
              error={composerError}
              onAttach={(files) => {
                setComposerError(undefined)
                setAttachments((current) => [...current, ...files])
              }}
              onRemoveAttachment={(index) => {
                setComposerError(undefined)
                setAttachments((current) => current.filter((_, at) => at !== index))
              }}
              value={creating || loaded ? draft : ''}
              onChange={setDraft}
              onSend={(behavior) => void send(behavior)}
              onStop={stop}
              running={running || Boolean(view?.bash)}
              model={view?.state.model}
              thinkingLevel={view?.state.thinkingLevel}
              choices={choices === undefined ? rememberedChoices : choices}
              onLoadChoices={loadChoices}
              onModelChange={changeModel}
              onThinkingChange={changeThinking}
              onCommand={runCommand}
            />
            {widgets.some(([, widget]) => widget.placement === 'belowEditor') || statuses.length > 0 ? (
              <div {...props(styles.footerLines)}>
                {widgets
                  .filter(([, widget]) => widget.placement === 'belowEditor')
                  .map(([key, widget]) => (
                    <pre key={key} data-testid="widget" {...props(styles.widget)}>
                      {widget.lines.join('\n')}
                    </pre>
                  ))}
                {statuses.length > 0 ? (
                  <div data-testid="statuses" {...props(styles.statuses)}>
                    {statuses.map(([key, text]) => (
                      <span key={key}>{text}</span>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        </footer>
      </main>

      {sharingId === activeId && sharingId ? <ShareSessionDialog id={sharingId} shared={!!(activeSession ?? snapshot?.session)?.shared} close={() => setSharingId(undefined)} /> : null}
      {preview && ready && sessionId ? (stacked ? (
        <Dialog fullScreen open title="Files" closeLabel="Close files" onOpenChange={(open) => { if (!open) {closePreview()} }}>
          <FilePanel mobile session={sessionId} target={preview.target} open={(target) => setPreview({ target })} back={() => setPreview({ target: null })} close={closePreview} />
        </Dialog>
      ) : <FilePanel mobile={false} session={sessionId} target={preview.target} open={(target) => setPreview({ target })} back={() => setPreview({ target: null })} close={closePreview} />) : null}

      {deleteTarget ? <DeleteProjectDialog project={deleteTarget} close={() => {
        setDeleteTarget(null)
        if (stacked) {setSheetOpen(true)}
      }} removed={() => {
        setProjects((current) => current.filter((item) => item.id !== deleteTarget.id))
        forget('projects')
        setDeleteTarget(null)
        if ((creating?.project ?? snapshot?.session.project ?? activeSession?.project) === deleteTarget.id) {
          creation.current++
          setCreating(null)
          setSheetOpen(false)
          void navigate({ to: '/', replace: true })
        }
      }} /> : null}
      <Dialog
        open={newProjectOpen}
        onOpenChange={setNewProjectOpen}
        title="New project"
        testIds={{ popup: 'new-project-dialog' }}
      >
        <form onSubmit={(event) => void createProject(event)} {...props(styles.dialogForm)}>
          <TextInput
            label="Name"
            placeholder="my-project"
            testId="new-project-name"
            autoFocus
            value={projectName}
            maxLength={80}
            onChange={(event) => {
              setProjectName(event.target.value)
              setProjectError(undefined)
            }}
          />
          {projectError ? (
            <p role="alert" data-testid="new-project-error" {...props(styles.error)}>
              {projectError}
            </p>
          ) : null}
          <div {...props(styles.dialogActions)}>
            <Button type="button" data-testid="new-project-cancel" onClick={() => setNewProjectOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="fill" data-testid="new-project-submit" disabled={creatingProject}>
              Create
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  )
}
