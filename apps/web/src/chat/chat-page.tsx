import { Button, Dialog, Icon, IconButton, Menu, Pane, PaneDivider, PaneGroup, Sheet, Spinner, TextInput, visuallyHidden } from '@bangent/ui'
import { size } from '@bangent/ui/tokens.stylex'
import { createSessionView, modelKey } from '@bangent/sdk';
import type { CatalogModel, ChoicesAnswer, Project, ProjectList, SettingsView } from '@bangent/sdk';
import { props } from '@stylexjs/stylex'
import { useNavigate } from '@tanstack/react-router'
import { lazy, Suspense, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent, RefObject } from 'react';
import { flushSync } from 'react-dom'
import { api } from '../api'
import { actionSignal, currentLogin, loginEnded } from '../api-fetch'
import { setWorkspaceTitle } from '../auth/workspace'
import { BrandMark } from '../brand-mark'
import { useI18n } from '../i18n/locale'
import { page } from '../page-styles'
import { cached, forget, peek, remember } from '../request-cache'
import { warn } from '../warn'
import { isAgentRestarting, isChatAgentRestarting } from './agent-restart'
import { answerDialog, askId, AskStack } from './asks';
import type { Ask, AskAnswer } from './asks';
import { HomeWork } from './home-work'
import { oversizeMessage } from './attachments-client'
import { Composer } from './composer';
import type { PiChoices } from './composer';
import { composerStatuses, fileMention, shellCommand } from './composer-model'
import type { BuiltinCommand } from './composer-model';
import { useUnsent } from './unsent'
import { ProjectMemory } from './project-memory-view'
import { UnsentDialog } from './unsent-dialog'
import { ConversationList, allProjects, orderProjects, sessionLabel } from './conversation-list'
import { RecentSessions } from './recent-sessions'
import { recentSessionsForProject } from './recent-sessions-model'
import { MarkdownExportStatus } from './markdown-export-status'
import { useMarkdownExport } from './use-markdown-export'
import { FileIndex } from './file-index'
import { PreviewContext } from './preview-context'
import type { PreviewTarget } from './preview-context'
import type { FileScope } from './use-file-search'
import { ShareSessionDialog } from './share-session-dialog'
import { lastFollowUpActivity } from './follow-ups'
import { FollowUpsDialog } from './follow-ups-dialog'
import { LoadingSkeleton, LoadingStatus } from './loading-skeleton'
import type { MessageList as Messages } from './message-list'
import type { HistoryMatchView as HistoryMatch } from './history-location'
import { ReplyEditsContext, sameAnswer } from './reply-edits'
import type { ReplyEdits } from './reply-edits'
import { railStyles } from './rail-styles'
import { ScrollRail } from './scroll-rail'
import { themeActionLabel, useTheme } from './theme-toggle'
import { CommandMenu } from './commands'
import type { ChatCommand } from './commands'
import { observeResultEnd, watchResult } from './session-attention'
import { prepareSession, useSession } from './use-session'
import type { SessionLoad } from './use-session'
import { HistoryEdge, HistoryEdgeSpace } from './history-edge'
import { useTranscriptWindow } from './use-transcript-window'
import { useReadingPosition } from './use-reading-position'
import { useHistorySearch } from './use-history-search'
import { TranscriptSearchBar } from './transcript-search-bar'
import { outputSpeed } from './usage'
import { SessionActivity } from './session-activity'
import { useSessionStats } from './use-session-stats'
import { useFirstMemory, useSubmissions } from './use-submissions'
import type { PendingSubmission } from './use-submissions'
import { FirstMemory } from './first-memory-view'
import { useLiveSessions } from './session-list-provider'
import { styles } from './chat-page-styles'
import { decision } from './decision-styles'
import { DeleteProjectDialog } from './delete-project-dialog'
import { DeletedNotice } from './deleted-notice'
import { useDeletedSession } from './deleted-session'
import { useDraftSave } from './use-draft-save'
import { stackQuery, useStacked } from './use-stacked'
import { useStickToBottom } from './use-stick-to-bottom'
import { useWorkspacePanes } from './use-workspace-panes'
import { useSettingsNavigation } from '../settings/use-settings-navigation'
import type { SettingsLocation } from '../settings/sections'

const FilePanel = lazy(() => import('./file-preview').then(module => ({ default: module.FilePanel })))
const SettingsPage = lazy(() => import('../settings/settings-page').then(module => ({ default: module.SettingsPage })))

type DialogFeedback = { dialog: string; status?: Awaited<ReturnType<typeof answerDialog>> }

const choicesOf = ({ models, commands }: ChoicesAnswer): PiChoices => ({
  models,
  commands: commands.map((command) => command.name),
})

const emptyTranscript = createSessionView()
const noProjects: ReadonlyArray<Project> = []
const chatWithFilesMin = `${Number.parseFloat(size.chatPaneMin) + Number.parseFloat(size.splitHandle) + Number.parseFloat(size.filesPaneMin)}px` as const

function isHtmlElement(element: Element | null): element is HTMLElement {
  return element?.namespaceURI === 'http://www.w3.org/1999/xhtml'
}

function isEventHtmlElement(target: EventTarget | null): target is HTMLElement {
  return target !== null && typeof target === 'object' && 'namespaceURI' in target && target.namespaceURI === 'http://www.w3.org/1999/xhtml'
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!isEventHtmlElement(target)) {return false}
  if (target.isContentEditable) {return true}
  const tag = target.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {return true}
  const role = target.getAttribute('role')
  return role === 'textbox' || role === 'searchbox' || role === 'combobox'
}

/** A field with no text has nothing of its own to undo, so Ctrl/⌘ Z there can undo the last delete. */
function holdsText(target: EventTarget | null): boolean {
  if (!isEditableTarget(target) || !isEventHtmlElement(target)) {return false}
  return !('value' in target) || target.value !== ''
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

// Disabled textareas receive pointer events but no click. A tap and the restored draft can finish in either order.
function useDraftFocus(ref: RefObject<HTMLTextAreaElement | null>, session: string | undefined, load: SessionLoad, blocked: boolean) {
  const pending = useRef<{ cancel: () => void; resume: () => void } | undefined>(undefined)
  const waiting = !blocked && load.status === 'loading' ? load : undefined
  const ready = !blocked && load.status === 'ready' && load.snapshot.session.id === session
  useLayoutEffect(() => () => pending.current?.cancel(), [session])
  useLayoutEffect(() => {
    if (ready) {pending.current?.resume(); return}
    // A new loading publication after a failed read starts a separate attempt.
    pending.current?.cancel()
    const input = ref.current
    if (!session || !waiting || !input) {return}
    const down = (start: PointerEvent) => {
      if (!start.isPrimary || start.button !== 0 || !input.disabled) {return}
      const sameLogin = currentLogin()
      const events = new AbortController()
      const options = { capture: true, passive: true, signal: events.signal }
      let released = false
      const cancel = () => {
        events.abort()
        pending.current = undefined
      }
      const resume = () => {
        if (!released || input.disabled) {return}
        cancel()
        if (ref.current !== input || document.hidden || !document.hasFocus() || !sameLogin()) {return}
        if (document.activeElement !== document.body && document.activeElement !== input) {return}
        // Discard the preview's invisible insertion point, never a new selection.
        if (document.activeElement === input && input.selectionStart !== input.selectionEnd) {return}
        const end = input.value.length
        input.setSelectionRange(end, end)
        if (document.activeElement === input) {return}
        const mode = input.getAttribute('inputmode')
        if (start.pointerType === 'touch') {input.inputMode = 'none'}
        input.focus({ preventScroll: true })
        if (start.pointerType === 'touch') {
          if (mode === null) {input.removeAttribute('inputmode')} else {input.inputMode = mode}
        }
      }
      const moved = (event: PointerEvent) => Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) > 8
      window.addEventListener('pointermove', (event) => {
        if (!released && event.pointerId === start.pointerId && moved(event)) {cancel()}
      }, options)
      window.addEventListener('pointerup', (event) => {
        if (event.pointerId !== start.pointerId || moved(event) || document.elementFromPoint(event.clientX, event.clientY) !== input) {cancel(); return}
        released = true
        // Enabled under the finger: native tap focus and caret placement follow pointerup.
        if (start.pointerType === 'touch' && !input.disabled) {
          input.addEventListener('click', resume, options)
        } else {resume()}
      }, options)
      window.addEventListener('focusin', (event) => {
        if (!released || event.target !== input) {cancel()}
      }, options)
      window.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' || event.key === 'Tab' || event.target !== document.body) {cancel()}
      }, options)
      for (const name of ['pointerdown', 'pointercancel', 'contextmenu', 'wheel', 'scroll', 'beforeinput', 'pagehide', 'popstate', loginEnded]) {
        window.addEventListener(name, cancel, options)
      }
      window.addEventListener('blur', cancel, { signal: events.signal })
      document.addEventListener('visibilitychange', cancel, options)
      pending.current = { cancel, resume }
    }
    input.addEventListener('pointerdown', down)
    return () => input.removeEventListener('pointerdown', down)
  }, [ref, session, waiting, ready])
}

const desk = () => typeof window !== 'undefined' && window.matchMedia('(pointer: fine)').matches

// The session route owns both renderers so a direct visit still preloads them before scroll restoration.
type ChatPageProps =
  | {
      project?: string
      prepareTranscript: () => void
      sessionId?: never
      readingOwner?: never
      MessageList?: never
      HistoryMatchView?: never
    }
  | {
      sessionId: string
      readingOwner: string | undefined
      MessageList: typeof Messages
      HistoryMatchView: typeof HistoryMatch
      project?: never
      prepareTranscript?: never
    }

export function ChatPage({ sessionId: routeId, project: routeProject, readingOwner, prepareTranscript, MessageList, HistoryMatchView }: ChatPageProps) {
  const { t } = useI18n()
  const navigate = useNavigate()
  const memory = useFirstMemory()
  const [created, setCreated] = useState<string>()
  const { sessions, loading: sessionsLoading, rename, setView, ...rail } = useLiveSessions()
  /**
   * On a desk, the new-session page and a session picked with the pointer open with the cursor in the composer; a phone waits
   * for a tap rather than raise its keyboard.
   */
  const [focusRequest, setFocusRequest] = useState<number | undefined>(() => desk() && routeId === undefined ? 0 : undefined)
  const [starting, setStarting] = useState(false)
  const [startError, setStartError] = useState<string>()
  const [settings, setSettings] = useState<SettingsView | undefined>(() => peek<SettingsView>('settings'))
  const [chosenModel, setChosenModel] = useState<CatalogModel>()
  const [chosenThinking, setChosenThinking] = useState<string>()
  const creation = useRef(0)
  const sessionId = routeId
  const [projectList, setProjects] = useState<ReadonlyArray<Project> | undefined>(() => peek<ProjectList>('projects')?.projects)
  const [listFailed, setListFailed] = useState(false)
  const projects = projectList ?? noProjects
  const [sheetOpen, showSheet] = useState(false)
  const [sheetPresent, setSheetPresent] = useState(false)
  const [navigating, setNavigating] = useState(false)
  const setSheetOpen = (open: boolean) => {
    showSheet(open)
    if (open) {setSheetPresent(true)}
  }
  useLayoutEffect(() => {
    const down = (event: PointerEvent) => {
      if (event.isPrimary && event.button === 0 && event.composedPath().some(node => isEventHtmlElement(node) && node.hasAttribute('data-chat-navigation'))) {setNavigating(true)}
    }
    const up = (event: PointerEvent) => {if (event.isPrimary) {setNavigating(false)}}
    const reset = () => setNavigating(false)
    document.addEventListener('pointerdown', down, true)
    document.addEventListener('pointerup', up, true)
    document.addEventListener('pointercancel', up, true)
    window.addEventListener('blur', reset)
    return () => {
      document.removeEventListener('pointerdown', down, true)
      document.removeEventListener('pointerup', up, true)
      document.removeEventListener('pointercancel', up, true)
      window.removeEventListener('blur', reset)
    }
  }, [])
  /** The file panel: closed, open on the file list (`target` null), or open on one file. */
  const [preview, setPreview] = useState<{ target: PreviewTarget | null; full?: boolean } | null>(null)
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
  const { collapsed, setCollapsed, railSize, setRailSize, fileSize, setFileSize } = useWorkspacePanes(!!preview)
  const settingsNav = useSettingsNavigation()
  const [query, setQuery] = useState('')
  const [scope, setScope] = useState(() => routeProject ?? rail.scopePreference ?? allProjects)
  const [sheetQuery, setSheetQuery] = useState('')
  const [sharingId, setSharingId] = useState<string>()
  const [followingId, setFollowingId] = useState<string>()
  const actionsTrigger = useRef<HTMLButtonElement>(null)
  const transcriptSearchInputRef = useRef<HTMLInputElement>(null)
  const transcriptSearchTriggerRef = useRef<HTMLButtonElement>(null)
  const [renameSignal, setRenameSignal] = useState(0)
  const [sheetRename, setSheetRename] = useState(false)
  const composerInput = useRef<HTMLTextAreaElement>(null)
  const entryTitle = useRef<HTMLHeadingElement>(null)
  const [draft, setDraft] = useState('')
  const [edits, setEdits] = useState<ReplyEdits>()
  const [references, setReferences] = useState<ReadonlyArray<string>>([])
  const addReference = (path: string) => setReferences((paths) => paths.includes(path) ? paths : [...paths, path])
  const replaceDraft = (text: string) => {
    setReferences([])
    setDraft(text)
  }
  const commandDraft = /^[!/]/.test(draft.trimStart())
  const referenceConflict = (references.length > 0 || !!edits) && commandDraft
  // A reopened draft is editable text, not chips. Never turn a command into an @-prefixed prompt on save.
  const prompt = references.length && !commandDraft ? `${references.map(fileMention).join(' ')} ${draft}` : draft
  const [movingTo, setMovingTo] = useState<string>()
  const [draftFor, setDraftFor] = useState<string | undefined>(undefined)
  const [localAsks, setLocalAsks] = useState<ReadonlyArray<Ask>>([])
  const [announcement, setAnnouncement] = useState<string | DialogFeedback>('')
  const [closedDialog, setClosedDialog] = useState<string>()
  const trash = useDeletedSession()
  const [commandsOpen, setCommandsOpen] = useState(false)
  const deleted = trash.deleted
  const [attachments, setAttachments] = useState<ReadonlyArray<File>>([])
  const conflictMessage = edits && commandDraft ? t('compose.commandEdits') : referenceConflict
    ? t(attachments.length && draft.trimStart().startsWith('!') ? 'compose.shellReferences' : 'compose.commandReferences')
    : undefined
  const [composerError, setComposerError] = useState<string | undefined>(undefined)
  const [deleteTarget, setDeleteTarget] = useState<Project | null>(null)
  const cancelDeleteProject = useRef<HTMLButtonElement>(null)
  const [newProjectOpen, setNewProjectOpen] = useState(false)
  const [projectName, setProjectName] = useState('')
  const [projectError, setProjectError] = useState<string | undefined>(undefined)
  const [creatingProject, setCreatingProject] = useState(false)
  const [choices, setChoices] = useState<PiChoices | null | undefined>(undefined)
  const [hiddenNotices, setHiddenNotices] = useState<ReadonlySet<string>>(new Set())
  const theme = useTheme()
  const stacked = useStacked()
  const activeId = sessionId ?? ''
  const rememberedChoices = useMemo(() => {
    if (sessionId === undefined) {return undefined}
    return peek<PiChoices>(`session:${sessionId}:choices`)
  }, [sessionId])

  const goTo = (id: string, replace = false) => navigate({ to: '/s/$sessionId', params: { sessionId: id }, replace })

  const { load, reload, loadEarlier, loadLater, hasPromptReceipt, history, rememberWindow, isCurrent } = useSession(sessionId, {
    owner: readingOwner,
    onMoved: (id) => void goTo(id, true),
    onDeleted: (id) => {
      if (id !== sessionId || id === deleted?.id) {return}
      draftSave.discard()
      discardSubmissions()
      setEdits(undefined)
      replaceDraft('')
      setAttachments([])
    },
  })
  const ready = load.status === 'ready' && load.snapshot.session.id === sessionId
  const markdownExport = useMarkdownExport(sessionId, ready ? load.traceEpoch : undefined, t)
  const view = ready ? load.view : undefined
  const snapshot = ready ? load.snapshot : undefined
  const orderedProjects = useMemo(() => orderProjects(projects), [projects])
  /** Without one in the URL, a new chat goes where the server would put it: the first project, else the workspace root. */
  const currentProject = sessionId === undefined ? (routeProject ?? orderedProjects[0]?.id ?? '.') : (snapshot?.session.project ?? '.')
  const unsent = useUnsent(currentProject)
  const transcript = view ?? history?.view
  const transcriptLoading = sessionId !== undefined && !ready && load.status !== 'missing' && transcript === undefined
  const base = ready ? load.base : (history?.base ?? 0)
  const { pending, sending, submit, retry, recover, discard: discardSubmissions } = useSubmissions(sessionId, load, hasPromptReceipt, reload, t)
  const fileIndex = useMemo(() => (sessionId ? new FileIndex((paths) => api.sessions.checkFiles(sessionId, paths)) : undefined), [sessionId])
  const cwd = snapshot?.session.cwd
  const previewContext = useMemo(
    () => (cwd !== undefined && fileIndex ? { cwd, files: fileIndex, open: openPreview } : null),
    [cwd, fileIndex],
  )
  const loaded = ready && draftFor === sessionId
  const agentRestarting = isChatAgentRestarting(sessionId, load, rail.restarting)

  const loadProjects = () => {
    void cached('projects', () => api.projects(), 300_000)
      .then((list) => setProjects(list.projects))
      .catch((error: unknown) => {
        setListFailed(true)
        if (!isAgentRestarting(error)) {warn('Listing projects failed', error)}
      })
  }
  const refreshProjects = useEffectEvent(loadProjects)
  useEffect(() => {
    if (!agentRestarting) {refreshProjects()}
  }, [agentRestarting])

  useEffect(() => {
    if (sessionId !== undefined || agentRestarting) {return}
    void cached('settings', () => api.settings.get(), 60_000)
      .then(setSettings)
      .catch((error: unknown) => {
        if (!isAgentRestarting(error)) {warn('Reading the default model failed', error)}
      })
  }, [sessionId, agentRestarting])

  const [previousRoute, setPreviousRoute] = useState(routeId)
  if (previousRoute !== routeId) {
    setPreviousRoute(routeId)
    setDraftFor(undefined)
    setEdits(undefined)
    setMovingTo(undefined)
    setLocalAsks([])
    if (typeof announcement !== 'string') {setAnnouncement('')}
    setClosedDialog(undefined)
    setChoices(undefined)
    setChosenThinking(undefined)
    setSharingId(undefined)
    setFollowingId(undefined)
    setAttachments([])
    setReferences([])
    setPreview(null)
    setComposerError(undefined)
  }

  const recoverMissingSession = useEffectEvent((wasOpen: boolean) => {
    if (!sessionId) {return}
    rail.sessionChanged(sessionId, null)
    if (unsent.parked?.session === sessionId) {
      const { project } = unsent.parked
      trash.setGone(true)
      void navigate({ to: '/', search: project === '.' ? {} : { project }, replace: true })
      return
    }
    // A local delete has already chosen its next page and carries its own Undo notice.
    if (wasOpen && sessionId === trash.deleted?.id) {return}
    if (sessionId !== trash.deleted?.id) {trash.setGone(true)}
    void navigate({ to: '/', search: {}, replace: true })
  })
  const missing = load.status === 'missing' ? load : undefined
  useEffect(() => {
    if (missing) {recoverMissingSession(missing.wasOpen)}
  }, [missing])

  const running = view?.running ?? false
  const executing = !!view?.bash || Object.values(view?.tools ?? {}).some(tool => tool.running && (tool.toolName === 'bash' || tool.toolName === 'bg_run'))
  const compacting = view?.compacting !== null && view?.compacting !== undefined
  const speed = view === undefined ? undefined : outputSpeed(view)
  const stats = useSessionStats(sessionId, load)
  // File checks are POSTs. Keep new mentions queued until the returning workspace can authorize them.
  useEffect(() => {
    if (!fileIndex) {return}
    const sync = () => fileIndex.setPaused(document.body.hasAttribute('data-workspace-paused'))
    const observer = new MutationObserver(sync)
    observer.observe(document.body, { attributes: true, attributeFilter: ['data-workspace-paused'] })
    sync()
    return () => {observer.disconnect(); fileIndex.setPaused(true)}
  }, [fileIndex])
  const recheckFiles = useEffectEvent(() => fileIndex?.recheck())
  useEffect(() => {
    if (!running) {recheckFiles()}
  }, [running])

  const trust = snapshot?.trust
  const dialogs = view?.dialogs
  const asks: Array<Ask> = useMemo(
    () => [
      ...(trust ? [{ kind: 'trust' as const, question: trust }] : []),
      ...(dialogs ?? []).filter(dialog => dialog.id !== closedDialog).map((dialog) => ({ kind: 'dialog' as const, dialog })),
      ...localAsks,
    ],
    [trust, dialogs, closedDialog, localAsks],
  )
  const feedback = typeof announcement === 'string' ? undefined : announcement
  if (feedback && asks[0] && askId(asks[0]) !== feedback.dialog) {setAnnouncement('')}
  else if (feedback?.status === 'session.answerClosed' && asks[0]?.kind === 'dialog') {setClosedDialog(feedback.dialog)}
  useEffect(() => {
    if (closedDialog) {reload()}
  }, [closedDialog, reload])
  const search = useHistorySearch(sessionId, snapshot, ready ? load.traceEpoch : undefined, reload)
  const searchOpen = search.open && ready
  const location = search.selection.location
  const { ref: scrollRef, onScroll, notePageUp, showJump, toBottom, scrollOnSend, scrollToTurn, observeContent, isLocked, placeAt, resetToTail, detach } = useStickToBottom(sessionId, transcript?.messages, view?.streaming, view?.bash, asks.length, pending.length)
  const reading = useReadingPosition({ session: sessionId, owner: readingOwner, snapshot: ready ? load : undefined, cached: history, paused: searchOpen, node: scrollRef, isLocked, lockAt: (top) => placeAt(top, 'lock'), resetToTail })
  const transcriptWindow = useTranscriptWindow({
    transcript, base, snapshot, version: ready ? load.traceEpoch : undefined, before: ready ? load.before : undefined,
    reading, loadEarlier, loadLater, scrollRef, placeAt, resetToTail, detach, paused: searchOpen,
  })
  useLayoutEffect(() => {
    if (ready && load.traceEpoch && transcriptWindow.view && !reading.waiting) {
      rememberWindow(load.snapshot, load.traceEpoch, transcriptWindow.view, transcriptWindow.base, prompt)
    }
  }, [ready, load, transcriptWindow.view, transcriptWindow.base, reading.waiting, rememberWindow, prompt])
  const sessionsRef = useRef<HTMLDivElement>(null)
  const onThreadScroll = () => {
    const pinned = onScroll()
    if (pinned !== undefined && !reading.waiting) {
      reading.cancel()
      reading.record(pinned)
    }
  }
  const jumpToLatest = () => {
    transcriptWindow.forget()
    reading.cancel()
    reading.record(true, true)
    if (!transcriptWindow.leave()) {toBottom()}
  }
  const hasMessages = pending.length > 0 || (transcript?.messages.some((entry) => entry.role !== 'system') ?? false) || Boolean(view?.streaming || view?.bash)
  const snapshotHasMessages = snapshot?.view.messages.some((entry) => entry.role !== 'system') ?? false
  /**
   * A session that has shown a message stays past its entry screen: a receipt can land before Pi has recorded the
   * message, and the entry title must not flash back in that gap.
   */
  const [contentSession, setContentSession] = useState<string>()
  const hadContent = sessionId !== undefined && (sessionId === contentSession || hasMessages || snapshotHasMessages)
  if (hadContent && sessionId !== contentSession) {setContentSession(sessionId)}
  const firstPrompt = sessionId === undefined || (ready && !hadContent && asks.length === 0)
  // Only a started conversation is pinned to its project. Save its references as ordinary editable @ text.
  const draftSave = useDraftSave(sessionId, hadContent ? prompt : draft, loaded, snapshot?.draft)
  if (snapshot && draftFor !== snapshot.session.id) {
    replaceDraft(draftSave.restore(snapshot.draft))
    setDraftFor(snapshot.session.id)
    setHiddenNotices(new Set(snapshot.view.notices.map((notice) => notice.id)))
  }

  const editorText = view?.editorText
  const [previousEditorId, setPreviousEditorId] = useState<string>()
  if (previousEditorId !== editorText?.id) {
    setPreviousEditorId(editorText?.id)
    if (editorText) {replaceDraft(editorText.text)}
  }

  const visibleSessions = sessions.filter((session) => session.id !== deleted?.id && (
    session.archived || session.hasMessages || session.waiting || session.result || session.id === activeId || rail.unconfirmed.has(session.id)
  ))
  const activeSession = sessions.find((session) => session.id === activeId) ?? rail.archived.find((session) => session.id === activeId)
  const shareAction = t('nav.shareSession')
  const downloadMarkdownAction = t('nav.downloadMarkdown')
  const copyMarkdownAction = t('nav.copyMarkdown')
  const archived = rail.archivedState[activeId] ?? (activeSession ?? snapshot?.session)?.archived ?? false
  const archiveAction = archived ? t('nav.restoreSession') : t('nav.archiveSession')
  const renameAction = t('nav.renameSession')
  const deleteAction = t('nav.deleteSession')
  // A new rail search clears its page, not the title of the conversation being opened.
  const [opening, setOpening] = useState<typeof activeSession>()
  if (!ready && activeSession && opening?.id !== activeId) {setOpening(activeSession)}
  else if (opening && (ready || opening.id !== activeId)) {setOpening(undefined)}
  const heading = activeSession ?? (opening?.id === activeId && !ready ? opening : undefined)
  const activeLabel = sessionId === undefined ? t('nav.newSession') : heading ? sessionLabel(heading.title, heading.hasMessages, t) : snapshot ? sessionLabel(snapshot.session.title, hasMessages, t) : ''
  const activity = useMemo(() => lastFollowUpActivity(view?.messages), [view?.messages])
  // The start of a schedule can be outside the snapshot or in a compacted turn. Read its status only on demand.
  const canFollow = ready && !archived && deleted?.id !== activeId && !(activeSession ?? snapshot?.session)?.shared &&
    !!(activity || load.snapshot.history.before || load.snapshot.view.messages.some(message => message.role === 'compactionSummary'))
  const follow = canFollow && followingId === activeId
  if (followingId && !follow) {setFollowingId(undefined)}
  const guardPrivateChat = rail.guardPrivateChat
  useLayoutEffect(() => {
    if (follow) {return guardPrivateChat(activeId, () => setFollowingId(undefined))}
  }, [follow, activeId, guardPrivateChat])
  const followAction = t('follow.title')
  const openFollowUps = () => setFollowingId(activeId)
  const closeFollowUps = () => {
    const trigger = actionsTrigger.current
    setFollowingId(undefined)
    requestAnimationFrame(() => {if (isCurrent()) {trigger?.focus({ preventScroll: true })}})
  }
  const fullFiles = !stacked && !!preview?.full
  const hasModal = !!settingsNav.panel || fullFiles || sheetOpen || newProjectOpen || deleteTarget !== null || sharingId !== undefined || commandsOpen || follow
  const covered = hasModal || (stacked && preview !== null) || searchOpen || location !== undefined
  const focusAsk = asks.length > 0 && desk() && !covered && !draft &&
    (document.activeElement === document.body || !!document.activeElement?.closest('footer form'))
  const readingHistory = reading.restoring || transcriptWindow.apart || showJump
  const acknowledged = useRef<string | undefined>(undefined)
  const resultId = covered || sheetPresent || navigating || readingHistory || running || agentRestarting || sending || !ready || load.reconnecting ? undefined : view?.resultId
  useLayoutEffect(() => {
    const root = scrollRef.current
    if (!root || acknowledged.current === resultId) {return}
    return watchResult(document, sessionId, resultId, (read) => observeResultEnd(root, read),
      async (id, result) => {
        acknowledged.current = result
        try {await api.sessions.acknowledgeResult(id, result)}
        catch (error) {
          if (acknowledged.current === result) {acknowledged.current = undefined}
          throw error
        }
      }, (error) => warn('Marking a chat result as read failed', error))
  }, [sessionId, resultId, scrollRef])

  useEffect(() => {
    const title = settingsNav.panel ? t('common.settings') : fullFiles ? t('nav.files') : activeLabel
    setWorkspaceTitle(title ? `${title} · bangent` : 'bangent')
  }, [activeLabel, settingsNav.panel, fullFiles, t])
  // An unscoped home lists work across projects even though the composer has a default destination.
  const [projectPanel, setProjectPanel] = useState<{ project: string; kind: 'memory' | 'work' }>()
  const panelProject = projectPanel?.kind === 'work' ? routeProject ?? '' : currentProject
  const panel = sessionId === undefined && projectPanel?.project === panelProject ? projectPanel.kind : undefined
  if (projectPanel && !panel) {setProjectPanel(undefined)}
  const plainFirst = sessionId === undefined && created === undefined && !attachments.length && !shellCommand(prompt) && !prompt.trimStart().startsWith('/')
  // Only an actual empty project list means the workspace root is the default.
  const awaitingProject = plainFirst && routeProject === undefined && projectList === undefined
  const settingsModel = settings?.models.find((entry) => modelKey(entry) === settings.model)
  /** The model and thinking level a new chat starts on: the picker's choice for this page, else the saved default. */
  const startModel = chosenModel ?? settingsModel
  const startThinking = chosenThinking ?? startModel?.thinkingLevel
  const activeProject = projects.find((project) => project.id === currentProject)
  // A move keeps the session id; wait for its new snapshot before accepting another selection or send.
  const movingProject = movingTo !== undefined
  if (movingProject && ready && currentProject === movingTo) {setMovingTo(undefined)}
  const editorDisabled = starting || movingProject || (sessionId !== undefined && !loaded)
  useDraftFocus(composerInput, sessionId, load, covered || starting || movingProject || asks.length > 0 || (ready && !loaded))
  const { picked, setPicked } = rail
  useLayoutEffect(() => {
    if (!picked || picked.id !== sessionId) {return}
    // The rail remounts on the way from the new-chat page. Keep the keyboard on the selected row.
    const row = sessionsRef.current?.querySelector<HTMLButtonElement>('[aria-current="page"]')
    if (document.activeElement === document.body) {row?.focus()}
    const cancel = (event?: PointerEvent | KeyboardEvent | FocusEvent) => {
      // Capture runs before the row can prevent a held Enter from activating it again.
      if (event && 'key' in event && event.target === row && event.key === 'Enter' && event.repeat) {return}
      setPicked(undefined)
    }
    if (!picked.pointer || !editorDisabled) {
      if (picked.pointer) {composerInput.current?.focus({ preventScroll: true })}
      cancel()
      return
    }
    // A second interaction while loading owns focus, even if it lands outside an input.
    const events = ['pointerdown', 'keydown', 'focusin'] as const
    for (const event of events) {window.addEventListener(event, cancel, true)}
    return () => {
      for (const event of events) {window.removeEventListener(event, cancel, true)}
    }
  }, [picked, setPicked, sessionId, editorDisabled])
  const fileScope = useMemo<FileScope | undefined>(() => {
    if (sessionId !== undefined) {return ready && !movingProject ? { kind: 'session', id: sessionId } : undefined}
    return activeProject ? { kind: 'project', id: activeProject.id } : undefined
  }, [sessionId, ready, activeProject, movingProject])
  // Only a home source visit parks the new-chat editor. Never hydrate a session or a different project from it.
  const [parked, setParked] = useState(() => sessionId === undefined ? unsent.parked : undefined)
  const [resumed, setResumed] = useState<string | null>()
  const [previewProject, setPreviewProject] = useState(currentProject)
  if (currentProject !== previewProject && (sessionId === undefined || ready)) {
    if (resumed) {
      setParked({ session: resumed, project: previewProject, text: draft, attachments, references })
      setResumed(undefined)
      setDraft('')
      setAttachments([])
    }
    setPreviewProject(currentProject)
    setPreview(null)
    setReferences([])
  }
  if (parked?.project === currentProject && (routeProject !== undefined || projectList !== undefined) && !draft && !attachments.length && !references.length) {
    setDraft(parked.text)
    setAttachments(parked.attachments)
    setReferences(parked.references)
    // null consumes an empty visit without tying a later draft to this project.
    setResumed(parked.text || parked.attachments.length || parked.references.length ? parked.session : null)
    setParked(undefined)
  }
  const { parkDraft } = unsent
  useLayoutEffect(() => {
    if (resumed !== undefined) {parkDraft(undefined)}
  }, [resumed, parkDraft])
  /** A remembered scope whose project is gone falls back to every project. */
  const activeScope = projects.some((project) => project.id === scope) ? scope : allProjects
  const newChatProject = activeScope === allProjects ? currentProject : activeScope
  const newProjectAction = t('nav.newProjectEllipsis')

  /** The rail reads one page for one project and one search; the sheet is the rail on a phone, so it reads its own search. */
  const listQuery = stacked || collapsed ? sheetQuery : query
  useEffect(() => {
    setView(activeScope === allProjects ? undefined : activeScope, listQuery)
  }, [activeScope, listQuery, setView])

  const selectSession = (id: string, focus = false, project?: string) => {
    unsent.leave()
    // A search hit changes scope without a second navigation back to the new-chat page.
    if (project !== undefined) {
      rail.setScopePreference(project)
      if (sessionId !== undefined) {setScope(project)}
    }
    rail.setPicked(desk() && !stacked ? { id, pointer: focus } : undefined)
    creation.current++
    setCreated(undefined)
    setStartError(undefined)
    if (id !== activeId) {
      memory.leave()
      draftSave.flush()
      prepareSession(id)
      void goTo(id)
    }
    setSheetOpen(false)
  }

  const visitSource = (id: string) => {
    parkDraft({ session: id, project: currentProject, text: draft, attachments, references })
    selectSession(id, true)
  }

  const newSession = (project?: string) => {
    memory.leave()
    const target = project ?? newChatProject
    unsent.leave()
    creation.current++
    draftSave.flush()
    setCreated(undefined)
    setStartError(undefined)
    setStarting(false)
    if (sessionId === undefined) {
      replaceDraft('')
      setAttachments([])
    }
    setLocalAsks([])
    setPreview(null)
    setChoices(undefined)
    setSheetOpen(false)
    setComposerError(undefined)
    if (sessionId === undefined) {setFocusRequest((count) => (count ?? 0) + 1)}
    void navigate({ to: '/', search: target === '.' ? {} : { project: target } })
  }

  const switchProject = async (project: string) => {
    if (hasMessages || movingProject) {return}
    memory.leave()
    setComposerError(undefined)
    selectScope(project)
    if (sessionId === undefined) {
      setCreated(undefined)
      setStartError(undefined)
      setFocusRequest((count) => (count ?? 0) + 1)
      return
    }
    draftSave.flush()
    setMovingTo(project)
    try {
      await api.sessions.setProject(sessionId, project)
      setEdits(undefined)
      forget(`session:${sessionId}:`)
      setChoices(undefined)
      reload()
    } catch (error) {
      setMovingTo(undefined)
      setComposerError(message(error))
    }
  }

  /**
   * The rail's scope is a way of looking, not a property of the session: it never moves a session between projects. On the
   * new-session page it also points the composer at what the rail shows, so one message goes there. Changing the session's
   * own project comes back through here, so the rail never hides the conversation it is showing.
   */
  const selectScope = (next: string) => {
    if (next !== scope) {memory.leave()}
    rail.setScopePreference(next)
    setScope(next)
    if (sessionId === undefined) {void navigate({ to: '/', search: next === allProjects || next === '.' ? {} : { project: next }, replace: true })}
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
      setProjectError(t('session.enterProjectName'))
      return
    }
    memory.leave()
    setCreatingProject(true)
    setProjectError(undefined)
    const moveCurrent = sessionId === undefined || (ready && !hasMessages)
    const permission = actionSignal()
    const created = await api.createProject({ name: trimmed }).catch((error: unknown) => {
      setProjectError(message(error))
      return undefined
    })
    if (created !== undefined) {
      forget('projects')
      setProjects((current) => [...(current ?? []).filter((entry) => entry.id !== created.id), created].sort((a, b) => a.name.localeCompare(b.name)))
      setNewProjectOpen(false)
      setProjectName('')
      if (!permission.aborted) {
        rail.setScopePreference(created.id)
        setScope(created.id)
        if (moveCurrent) {await switchProject(created.id)}
        else {newSession(created.id)}
      }
    }
    setCreatingProject(false)
  }

  /** Deletes at once and offers Undo where the question used to be (ADR 0035). */
  const deleteSession = (id: string, label: string) => {
    memory.leave()
    setAnnouncement(t('session.deleted', { title: label }))
    forget(`session:${id}:`)
    trash.remove({ id, label }, (error) => setComposerError(message(error)))
    if (id !== activeId) {return}
    const next = sessions.find((session) => session.id !== id && !session.archived && session.hasMessages)
    if (next) {return selectSession(next.id)}
    newSession(currentProject !== '.' ? currentProject : undefined)
  }

  const undoDelete = () => {
    void trash.restore().then(
      (target) => {
        if (!target) {return}
        setAnnouncement(t('session.restored'))
        selectSession(target.id, true)
      },
      () => setComposerError(t('session.restoreFailed')),
    )
  }

  /** On a desk, a notice that leaves while it holds focus hands it to the composer, not to the page body. */
  const leaveNotice = (heldFocus: boolean, leave: () => void) => {
    leave()
    if (heldFocus && desk()) {setFocusRequest((count) => (count ?? 0) + 1)}
  }

  const loadChoices = () => {
    if (sessionId === undefined || !ready || snapshot?.cursor === null) {return}
    const id = sessionId
    void cached(`session:${id}:choices`, async () => choicesOf(await api.sessions.choices(id)), 60_000)
      .then((result) => {
        if (isCurrent()) {setChoices(result)}
      })
      .catch((error: unknown) => {
        if (isAgentRestarting(error)) {return}
        warn('Asking Pi for its models and commands failed', error)
        if (isCurrent()) {setChoices(null)}
      })
  }

  const refreshChoices = useEffectEvent(loadChoices)
  const piUp = ready && snapshot?.cursor !== null
  useEffect(() => {
    if (piUp && !agentRestarting) {refreshChoices()}
  }, [piUp, agentRestarting, sessionId])

  const answer = (ask: Ask, reply: AskAnswer) => {
    if (sessionId === undefined) {return}
    const id = sessionId
    if (ask.kind === 'dialog' && reply.kind === 'dialog') {
      if (feedback?.dialog === ask.dialog.id && feedback.status !== 'session.answerUnconfirmed') {return}
      const attempt = { dialog: ask.dialog.id }
      setAnnouncement(attempt)
      void answerDialog(id, ask.dialog.id, reply.answer).then(status => {
        setAnnouncement(current => current === attempt ? { ...attempt, status } : current)
      })
      return
    }
    setAnnouncement(t('session.answered'))
    if (ask.kind === 'trust' && reply.kind === 'trust') {
      void api.sessions
        .trust(id, reply.choice)
        .then(reload)
        .catch((error: unknown) => setComposerError(message(error)))
      return
    }
    setLocalAsks((current) => current.filter((entry) => askId(entry) !== askId(ask)))
    if (ask.kind === 'pick' && reply.kind === 'pick' && reply.value !== undefined) {
      memory.leave()
      void api.sessions
        .fork(id, reply.value)
        .then((session) => {if (isCurrent()) {void goTo(session.id)}})
        .catch((error: unknown) => setComposerError(message(error)))
    }
  }

  const ask = (next: Ask) => {
    setSheetOpen(false)
    setLocalAsks((current) => [...current.filter((entry) => askId(entry) !== askId(next)), next])
  }

  const failed = (error: unknown) => setComposerError(message(error))
  const runCommand = (command: BuiltinCommand) => {
    if (command === 'new') {return newSession()}
    if (sessionId === undefined) {return}
    const id = sessionId
    switch (command) {
      case 'compact':
        return void api.sessions.compact(id).catch(failed)
      case 'clone':
        memory.leave()
        return void api.sessions
          .clone(id)
          .then((session) => {if (isCurrent()) {void goTo(session.id)}})
          .catch(failed)
      case 'fork':
        return void api.sessions
          .forkPoints(id)
          .then((points) => {
            if (!isCurrent()) {return}
            if (points.length === 0) {return setComposerError(t('session.noEarlierPrompt'))}
            ask({ kind: 'pick', id: `fork:${id}`, question: t('session.forkQuestion'), options: points.map((point) => ({ value: point.entryId, label: (point.text.split('\n', 1)[0] ?? '').slice(0, 120) })) })
          })
          .catch(failed)
      case 'model':
      case 'thinking':
        return
    }
  }

  const changeModel = (model: CatalogModel) => {
    if (sessionId === undefined) {
      setChosenModel(model)
      setChosenThinking(undefined)
      void api.settings
        .saveModel(model)
        .then((saved) => {
          remember('settings', saved)
          setSettings(saved)
        })
        .catch((error: unknown) => setComposerError(message(error)))
      return
    }
    void api.sessions
      .setModel(sessionId, model)
      .catch((error: unknown) => setComposerError(message(error)))
  }

  const changeThinking = (level: string) => {
    if (sessionId !== undefined) {
      void api.sessions.setThinkingLevel(sessionId, level).catch((error: unknown) => setComposerError(message(error)))
      return
    }
    setChosenThinking(level)
    const model = startModel
    if (model === undefined) {return}
    void api.settings
      .saveModel(model, level)
      .then((saved) => {
        remember('settings', saved)
        setSettings(saved)
      })
      .catch((error: unknown) => setComposerError(message(error)))
  }

  /** The first message: starts a session for it, then sends it from the session page, where Pi's own questions can open. */
  const startSession = async (text: string, files: ReadonlyArray<File>, behavior?: 'followUp') => {
    const signal = actionSignal()
    if (signal.aborted || awaitingProject || (plainFirst && unsent.full)) {return}
    prepareTranscript?.()
    const finish = plainFirst ? unsent.begin(currentProject, prompt, () => {
      creation.current++
      setStarting(false)
      setStartError(undefined)
      replaceDraft('')
    }) : undefined
    const attempt = ++creation.current
    setStarting(true)
    setStartError(undefined)
    const reuse = created
    const body = currentProject === '.' ? {} : { project: currentProject }
    const wasRemoved = plainFirst ? rail.trackCreation() : undefined
    const observe = !reuse && !behavior && !shellCommand(text) && !text.startsWith('/') && !document.hidden &&
      typeof AbortSignal.any === 'function' && typeof AbortSignal.timeout === 'function'
      ? memory.begin(currentProject, currentLogin()) : undefined
    const made = reuse === undefined ? await api.sessions.create(body).catch((error: unknown) => {
      if (creation.current === attempt) {setStartError(message(error))}
      return undefined
    }) : undefined
    const removed = wasRemoved?.(made?.id)
    if (finish && !finish()) {return}
    if (signal.aborted) {
      if (creation.current === attempt) {setStarting(false)}
      return
    }
    const id = reuse ?? made?.id
    if (id !== undefined && creation.current !== attempt && reuse === undefined && !removed) {
      void api.sessions.delete(id).catch((error: unknown) => warn('Deleting the unused session failed', error))
    }
    if (id !== undefined && creation.current === attempt) {
      setCreated(id)
      replaceDraft('')
      setAttachments([])
      void submit({ id: crypto.randomUUID(), session: id, text, files, behavior }, made, made && !removed ? observe?.(made) : undefined)
      await goTo(id).catch((error: unknown) => {
        if (memory.snapshot()?.id === id) {memory.leave()}
        if (creation.current === attempt) {setStartError(message(error))}
      })
    }
    if (creation.current === attempt) {setStarting(false)}
  }

  const answerBusy = editorDisabled || sending || running || compacting || !!view?.bash || !!view?.streaming || asks.length > 0 || agentRestarting || (ready && !!load.reconnecting)
  const stale = edits && !sameAnswer(edits.answerEdit, view?.currentAnswer)
  const blockedEdit = !!edits && (answerBusy || !!stale)
  const send = (behavior?: 'followUp') => {
    if (sessionId !== undefined && !isCurrent()) {return}
    const text = prompt.trim()
    if (actionSignal().aborted || (!edits && !text && attachments.length === 0) || editorDisabled || referenceConflict || blockedEdit) {return}
    const oversize = attachments.map((file) => oversizeMessage(file, t)).find(Boolean)
    if (oversize) {return setComposerError(oversize)}
    setComposerError(undefined)
    if (sessionId === undefined) {
      void startSession(text, attachments, behavior)
      return
    }
    setHiddenNotices(new Set(view?.notices.map((notice) => notice.id)))
    setEdits(undefined)
    replaceDraft('')
    setAttachments([])
    transcriptWindow.leave()
    reading.cancel()
    reading.record(true, true)
    scrollOnSend()
    const edit = edits && { answerEdit: edits.answerEdit, preview: edits.text, draftBase: draftSave.take() }
    void submit({ id: crypto.randomUUID(), session: sessionId, text, files: attachments, behavior, edit })
  }

  const retrySubmission = async (item: PendingSubmission) => {
    const accepted = await retry(item)
    if (accepted && await draftSave.clearRestored(accepted) && isCurrent()) {setDraft('')}
  }

  const stop = () => {
    if (sessionId !== undefined) {void api.sessions.abort(sessionId).catch((error: unknown) => warn('Stopping failed', error))}
  }

  if (!sheetOpen && (sheetRename || sheetQuery !== '')) {
    setSheetRename(false)
    setSheetQuery('')
  }

  const startRename = () => {
    if (archived) {rail.setArchiveOpen(true)}
    if (window.matchMedia(stackQuery).matches) {
      setSheetRename(true)
      setSheetOpen(true)
    } else {setCollapsed(false); setRenameSignal((count) => count + 1)}
  }

  const renameSession = (id: string, title: string) =>
    void rename(id, title).catch((error: unknown) => setComposerError(message(error)))

  const setSessionArchived = (id: string, nextArchived: boolean) => {
    if (nextArchived) {memory.leave()}
    void rail.setArchived(id, nextArchived).catch((error: unknown) => setComposerError(message(error)))
  }

  const settingsTrigger = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (settingsNav.panel || !settingsTrigger.current) {return}
    const previous = settingsTrigger.current
    settingsTrigger.current = null
    const focus = previous.isConnected ? previous : document.querySelector<HTMLElement>(stacked ? '[data-testid="sessions-trigger"]' : '[data-testid="open-settings"]')
    focus?.focus({ preventScroll: true })
  }, [settingsNav.panel, stacked])
  const showSettings = (location: SettingsLocation) => {
    settingsTrigger.current = document.activeElement?.closest<HTMLElement>('button, input, textarea') ?? null
    setSheetOpen(false)
    settingsNav.show(location)
  }
  const openSettings = () => showSettings({})
  const openUsage = () => showSettings({ section: 'usage' })

  const canSearch = ready && (hasMessages || load.before !== null || search.open)

  const openTranscriptSearch = () => {
    if (!canSearch) {return}
    reading.cancel()
    search.show()
    requestAnimationFrame(() => {
      transcriptSearchInputRef.current?.focus({ preventScroll: true })
      transcriptSearchInputRef.current?.select()
    })
  }

  const closeTranscriptSearch = () => {
    search.close()
    requestAnimationFrame(() => transcriptSearchTriggerRef.current?.focus({ preventScroll: true }))
  }

  const searchRef = useRef<HTMLInputElement>(null)
  const onShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (settingsNav.panel || fullFiles || follow || panel || memory.snapshot()?.dialog || event.isComposing || event.defaultPrevented) {return}
    if (event.key === 'PageUp' && event.isTrusted && !covered && !reading.waiting && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
      notePageUp(event.target)
    }
    if (!isEditableTarget(event.target) && ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) {reading.cancel()}
    if (searchOpen && event.key === 'Escape' && !event.metaKey && !event.ctrlKey && !event.altKey && !hasModal) {
      event.preventDefault()
      closeTranscriptSearch()
      return
    }
    if (!event.metaKey && !event.ctrlKey && !event.altKey && event.key === '/') {
      if (canSearch && !hasModal && !isEditableTarget(event.target)) {
        event.preventDefault()
        openTranscriptSearch()
      }
      return
    }
    if (!(event.metaKey || event.ctrlKey) || event.altKey) {return}
    const key = event.key.toLowerCase()
    if (key === 'z' && !event.shiftKey && deleted && !holdsText(event.target)) {
      event.preventDefault()
      undoDelete()
    } else if (key === 'k' && !event.shiftKey && !newProjectOpen && deleteTarget === null && sharingId === undefined) {
      event.preventDefault()
      setSheetOpen(false)
      setCommandsOpen((open) => !open)
    } else if (key === 'o' && event.shiftKey) {
      event.preventDefault()
      newSession()
      setFocusRequest((count) => (count ?? 0) + 1)
    } else if (key === 'f' && event.shiftKey && canSearch && !hasModal) {
      event.preventDefault()
      openTranscriptSearch()
    }
  })
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onShortcut(event)
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [])

  const startNewSession = () => {
    newSession()
    setFocusRequest((count) => (count ?? 0) + 1)
  }
  const filesCommand: ChatCommand = { value: 'files', label: preview ? t('nav.closeFiles') : t('nav.openFiles'), icon: 'panel-right', run: () => (preview ? closePreview() : openPreview(null)) }
  const chatCommands: ReadonlyArray<ChatCommand> = ready && sessionId !== undefined ? [
    ...(canSearch ? [{ value: 'search', label: t('search.open'), icon: 'search' as const, shortcut: '/', run: openTranscriptSearch }] : []),
    filesCommand,
    ...(canFollow ? [{ value: 'follow-ups', label: followAction, icon: 'rotate-ccw' as const, run: openFollowUps }] : []),
    { value: 'share', label: shareAction, icon: 'share' as const, run: () => setSharingId(activeId) },
    { value: 'download', label: downloadMarkdownAction, icon: 'download' as const, run: () => markdownExport.start('download') },
    { value: 'copy', label: copyMarkdownAction, icon: 'copy' as const, run: () => markdownExport.start('copy') },
    { value: 'rename', label: renameAction, icon: 'pencil' as const, run: startRename },
    { value: 'archive', label: archiveAction, icon: archived ? 'archive-restore' as const : 'archive' as const, run: () => setSessionArchived(activeId, !archived) },
    { value: 'delete', label: deleteAction, icon: 'trash' as const, tone: 'danger' as const, run: () => deleteSession(activeId, activeLabel) },
  ] : fileScope ? [filesCommand] : []
  const appCommands: ReadonlyArray<ChatCommand> = [
    { value: 'new', label: t('nav.newChat'), icon: 'plus', shortcut: 'mod+shift+o', run: startNewSession },
    ...(deleted ? [{ value: 'undo', label: t('commands.undoDelete'), icon: 'rotate-ccw' as const, shortcut: 'mod+z', keywords: [deleted.label], run: undoDelete }] : []),
    { value: 'settings', label: t('common.settings'), icon: 'sliders', run: openSettings },
    { value: 'usage', label: t('common.usage'), icon: 'chart', run: openUsage },
    { value: 'theme', label: themeActionLabel(theme.next, t), icon: theme.next === 'dark' ? 'moon' : 'sun', run: theme.toggle },
  ]
  const sessionCommands: ReadonlyArray<ChatCommand> = visibleSessions
    .filter((session) => session.id !== activeId && !session.archived && session.hasMessages)
    .map((session) => ({
      value: `session:${session.id}`,
      label: sessionLabel(session.title, session.hasMessages, t),
      keywords: [projects.find((project) => project.id === session.project)?.name ?? session.project],
      run: () => selectSession(session.id),
    }))

  /** Settings, usage and the theme belong to no session: they sit at the foot of the rail. */
  const globalActions = (settingsTestId: string) => (
    <div data-testid="sidebar-footer" {...props(styles.globalActions)}>
      <Button variant="quiet" data-testid={settingsTestId} style={[railStyles.item, styles.settingsButton]} onClick={openSettings}>
        <Icon name="sliders" tone="muted" />
        {t('common.settings')}
      </Button>
      <Menu align="end" triggerTestId="workspace-actions" trigger={<IconButton name="more-horizontal" label={t('settings.more')} />}
        items={[
          { label: t('common.usage'), icon: 'chart' },
          { label: t('commands.title'), icon: 'command' },
          { label: themeActionLabel(theme.next, t), icon: theme.next === 'dark' ? 'moon' : 'sun' },
          { label: t('settings.diagnostics'), icon: 'pulse' },
        ]}
        onSelect={action => {
          if (action === t('common.usage')) {openUsage()}
          else if (action === t('commands.title')) {setSheetOpen(false); setCommandsOpen(true)}
          else if (action === t('settings.diagnostics')) {showSettings({ section: 'diagnostics' })}
          else {theme.toggle()}
        }} />
    </div>
  )

  const list = (sheet: boolean) => (
    <ConversationList
      sheet={sheet}
      prepareTranscript={prepareTranscript}
      projects={projects}
      sessions={visibleSessions}
      unconfirmed={rail.unconfirmed}
      loading={sessionsLoading}
      hasMore={rail.hasMore}
      loadingMore={rail.loadingMore}
      onLoadMore={() => void rail.loadMore()}
      archived={rail.archived}
      archivedCount={rail.archivedCount}
      archivedLoading={rail.archivedLoading}
      archivedLoadingMore={rail.archivedLoadingMore}
      archivedHasMore={rail.archivedHasMore}
      onLoadArchivedMore={() => void rail.loadMoreArchived()}
      archiveOpen={rail.archiveOpen}
      onArchiveOpenChange={rail.setArchiveOpen}
      counts={rail.counts}
      query={sheet ? sheetQuery : query}
      renameSignal={renameSignal}
      renameOnMount={sheet && sheetRename}
      activeId={activeId}
      scope={activeScope}
      onSelectScope={selectScope}
      onSelect={selectSession}
      onRename={renameSession}
      onArchive={id => setSessionArchived(id, true)}
      onProjectSettings={settings?.computer ? project => showSettings({ section: 'projects', target: project.id }) : undefined}
      onRestore={(id) => setSessionArchived(id, false)}
      restoringIds={rail.archivingIds}
      onNewSession={(project) => newSession(project)}
      onNewProject={openNewProject}
      onDeleteProject={(project) => {
        setSheetOpen(false)
        setDeleteTarget(project)
      }}
    />
  )

  const referencePreview = (path: string) => {
    addReference(path)
    // Remove the modal before focusing, still inside the tap that can raise the keyboard.
    if (stacked || fullFiles) {flushSync(() => setPreview(null))}
    composerInput.current?.focus()
  }
  const filePanel = preview && fileScope ? (
    <Suspense fallback={<p role="status" {...props(styles.notice)}>{t('common.loading')}</p>}>
      <FilePanel key={`${fileScope.kind}:${fileScope.id}`} mobile={stacked} selectSession={selectSession} scope={fileScope} target={preview.target}
        session={view && cwd !== undefined ? { cwd, base, messages: view.messages } : undefined}
        reference={editorDisabled ? undefined : referencePreview}
        full={fullFiles} toggleFull={() => setPreview({ ...preview, full: !fullFiles })}
        open={(target) => setPreview({ ...preview, target })} back={() => setPreview({ ...preview, target: null })} close={closePreview} />
    </Suspense>
  ) : null

  const recent = sessionId === undefined && !sessionsLoading && !prompt.trim() && attachments.length === 0 && asks.length === 0 &&
    listQuery.trim() === '' && projectList !== undefined && (currentProject === '.' || activeProject !== undefined)
    ? recentSessionsForProject(visibleSessions, currentProject) : []
  const recentWork = recent.length > 0 ? <RecentSessions prepareTranscript={prepareTranscript} sessions={recent} onSelect={session => selectSession(session.id, true)} /> : null
  const notices = (view?.notices ?? []).filter((notice) => !hiddenNotices.has(notice.id))
  const hostError = view?.host.status === 'exited' ? view.host.error : undefined
  const widgets = Object.entries(view?.widgets ?? {})
  const { visible: statuses, extensions } = composerStatuses(view?.statuses ?? {})
  const awaitingResponse = view?.awaitingResponse === true
    && asks.length === 0 && !view.retry && !compacting && !view.bash && view.host.status !== 'exited'
  // The entry page hides the transcript, so its own progress stands under the composer instead.
  const startStatus = !firstPrompt ? undefined
    : awaitingResponse ? t('status.awaitingResponse')
    : !running && (starting || sending) ? t('transcript.sending')
    : undefined

  return (
    <>
    <div data-testid="chat-page" inert={!!settingsNav.panel} {...props(styles.shell, !!settingsNav.panel && styles.obscured)}>
      <PaneGroup orientation="horizontal" className={props(styles.group).className} onLayoutCommit={([rail]) => setRailSize(rail)}>
      {!collapsed && stacked === false && <Pane id="sessions-pane" defaultSize={railSize} minSize={size.paneMinHeight} maxSize="40%" className={props(styles.railOnly).className}>
        <aside inert={fullFiles} {...props(styles.sidebar)}>
          <div {...props(styles.sidebarHeader)}>
            <p {...props(styles.brand, styles.railBrand)}>
              <BrandMark />
              bangent
            </p>
            <IconButton data-testid="open-commands" label={t('commands.title')} name="command" aria-keyshortcuts="Control+K Meta+K" onClick={() => setCommandsOpen(true)} />
            <IconButton label={t('nav.collapseSidebar')} name="panel-left" onClick={() => setCollapsed(true)} />
          </div>
          <div ref={sessionsRef} {...props(styles.sidebarBody)}>
            <div {...props(styles.search)}>
              <TextInput
                label={t('nav.searchSessions')}
                hideLabel
                placeholder={t('nav.searchSessions')}
                style={styles.searchField}
                testId="session-search"
                inputRef={searchRef}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {setQuery('')}
                }}
              />
              <span {...props(styles.searchIcon)}><Icon name="search" /></span>
            </div>
            {list(false)}
          </div>
          {globalActions('open-settings')}
        </aside>
      </Pane>}
      {!collapsed && stacked === false && <PaneDivider label={t('nav.resizeSessions')} style={[styles.railOnly, fullFiles && styles.obscured]} />}
      {/* Files split the reading area, never the session rail. */}
      <Pane id="workspace-pane" minSize={filePanel && !stacked ? chatWithFilesMin : size.chatPaneMin}>
      <PaneGroup orientation="horizontal" className={props(styles.group).className} onLayoutCommit={([, files]) => setFileSize(files)}>
      <Pane id="chat-pane" minSize={size.chatPaneMin} className={props(styles.pane, styles.readingSurface).className}>
      <main inert={fullFiles} aria-busy={sessionId !== undefined && !ready} {...props(styles.main)}>
        <header {...props(page.column, styles.header, firstPrompt && styles.headerPadding)}>
          <div data-chat-navigation="" {...props(styles.mobileOnly)}>
            <Sheet
              navigation
              returnControl={cancelDeleteProject}
              onOpenChangeComplete={setSheetPresent}
              side="start"
              trigger={<IconButton name="panel-left" size={20} label={t('nav.openSessions')} />}
              title={t('nav.sessions')}
              closeLabel={t('common.close')}
              open={sheetOpen}
              onOpenChange={setSheetOpen}
              testIds={{ trigger: 'sessions-trigger', popup: 'sessions-sheet', close: 'sessions-close' }}
              footer={globalActions('open-settings-sheet')}
            >
              <TextInput label={t('nav.searchSessions')} hideLabel placeholder={t('nav.searchSessions')} value={sheetQuery} onChange={(event) => setSheetQuery(event.target.value)} />
              {list(true)}
            </Sheet>
          </div>
          {collapsed ? (
            <div {...props(styles.desktopOnly)}>
              <IconButton label={t('nav.expandSidebar')} name="panel-left" onClick={() => setCollapsed(false)} />
            </div>
          ) : null}
          {firstPrompt ? (
            activeProject || orderedProjects.length > 0 ? (
              <Menu
                align="start"
                triggerTestId="project-picker"
                trigger={
                  <Button variant="quiet" style={styles.headerProjectPicker}>
                    <Icon name="folder" tone="muted" />
                    <span title={activeProject?.path ?? (currentProject === '.' ? t('home.workspace') : currentProject)} {...props(styles.headerProjectName)}>
                      {currentProject === '.' ? t('home.workspace') : activeProject?.name ?? currentProject}
                    </span>
                    <Icon name="chevron-down" tone="muted" />
                  </Button>
                }
                items={[
                  ...orderedProjects.map((project) => project.id === currentProject ? { label: project.name, icon: 'check' as const } : project.name),
                  ...(orderedProjects.length > 0 ? [{ separator: true as const }] : []),
                  { label: newProjectAction, icon: 'plus' as const },
                ]}
                onSelect={(item) => {
                  if (item === newProjectAction) {return openNewProject()}
                  const target = orderedProjects.find((project) => project.name === item)
                  if (target && target.id !== currentProject) {void switchProject(target.id)}
                }}
              />
            ) : (
              <div {...props(styles.headerProjectEmpty, sessionId === undefined && styles.homeProjectSlot)}>
                <span {...props(styles.headerProjectLabel)}>bangent</span>
                {projectList !== undefined && orderedProjects.length === 0 ? (
                  <Button data-testid="empty-new-project" style={styles.headerNewProject} onClick={openNewProject}>
                    <Icon name="plus" tone="inherit" />
                    {t('nav.newProject')}
                  </Button>
                ) : null}
              </div>
            )
          ) : (
            <h1 title={activeLabel} {...props(styles.title)}>
              {activeLabel}
            </h1>
          )}
          <div {...props(styles.actions, !firstPrompt && styles.headerPadding)}>
            {canSearch || (sessionId !== undefined && !ready && heading?.hasMessages !== false) ? (
              <IconButton
                disabled={!canSearch}
                ref={transcriptSearchTriggerRef}
                data-testid="transcript-search-trigger"
                name="search"
                label={searchOpen ? t('search.close') : t('search.open')}
                aria-expanded={searchOpen}
                active={searchOpen}
                onClick={() => (searchOpen ? closeTranscriptSearch() : openTranscriptSearch())}
              />
            ) : null}
            {fileScope?.kind === 'project' ? (
              <Button variant="quiet" style={preview !== null && styles.filesOpen} aria-label={filesCommand.label} aria-expanded={preview !== null} onClick={filesCommand.run}>
                <Icon name="panel-right" tone="inherit" />{t('nav.files')}
              </Button>
            ) : sessionId !== undefined ? (
              <IconButton name="panel-right" disabled={!ready} label={filesCommand.label} aria-expanded={preview !== null} active={preview !== null} onClick={filesCommand.run} />
            ) : null}
            {ready ? <Menu
              align="end"
              triggerTestId="session-actions"
              trigger={<IconButton ref={actionsTrigger} label={t('nav.sessionActions')} name="more-horizontal" />}
              items={[
                ...(canFollow ? [{ label: followAction, icon: 'rotate-ccw' as const }] : []),
                { label: shareAction, icon: 'share' as const },
                { label: downloadMarkdownAction, icon: 'download' as const },
                { label: copyMarkdownAction, icon: 'copy' as const },
                { separator: true },
                { label: renameAction, icon: 'pencil' as const },
                { label: archiveAction, icon: archived ? 'archive-restore' as const : 'archive' as const },
                { label: deleteAction, tone: 'danger' as const, icon: 'trash' as const },
              ]}
              onSelect={(item) => {
                if (item === followAction) {openFollowUps()}
                else if (item === shareAction) {setSharingId(activeId)}
                else if (item === downloadMarkdownAction) {markdownExport.start('download')}
                else if (item === copyMarkdownAction) {markdownExport.start('copy')}
                else if (item === renameAction) {startRename()}
                else if (item === archiveAction) {setSessionArchived(activeId, !archived)}
                else if (item === deleteAction) {deleteSession(activeId, activeLabel)}
              }}
            /> : sessionId !== undefined ? <IconButton disabled label={t('nav.sessionActions')} name="more-horizontal" /> : null}
          </div>
        </header>

        {ready && archived ? (
          <div role="status" data-testid="archived-banner" {...props(styles.archivedStrip)}>
            <div {...props(page.column, styles.archivedBar)}>
              <span {...props(styles.archivedLabel)}>
                <Icon name="archive" tone="muted" />
                <span>{t('session.archivedBanner')}</span>
              </span>
              <Button
                variant="line"
                data-testid="restore-active-session"
                disabled={rail.archivingIds.has(activeId)}
                onClick={() => setSessionArchived(activeId, false)}
              >
                <Icon name="archive-restore" tone="inherit" />
                {t('nav.restoreSession')}
              </Button>
            </div>
          </div>
        ) : null}

        {searchOpen ? (
          <TranscriptSearchBar
            query={search.query}
            activeIndex={search.selection.index}
            total={search.state.total}
            phase={search.state.phase}
            segmented={search.segmented}
            locating={search.selection.pendingIndex !== undefined}
            locationFailed={search.selection.failed === true}
            atLocation={location !== undefined}
            inputRef={transcriptSearchInputRef}
            onQueryChange={search.change}
            onPrevious={() => search.choose(-1)}
            onNext={() => search.choose(1)}
            onRetry={() => {
              transcriptSearchInputRef.current?.focus({ preventScroll: true })
              search.retry()
            }}
            onContinue={() => {
              transcriptSearchInputRef.current?.focus({ preventScroll: true })
              search.continueSearch()
            }}
            onReturn={() => {
              search.leaveLocation()
              transcriptSearchInputRef.current?.focus({ preventScroll: true })
            }}
            onClose={closeTranscriptSearch}
          />
        ) : null}

        <div {...props(styles.viewport, firstPrompt && styles.entryViewport)} onPointerDownCapture={reading.waiting ? undefined : reading.cancel} onWheelCapture={reading.cancel} onTouchMoveCapture={reading.cancel}>
          <MarkdownExportStatus {...markdownExport} />
          <LoadingStatus loading={transcriptLoading} label={t('transcript.loading')} />
          <div ref={scrollRef} onScroll={onThreadScroll} inert={location !== undefined} data-testid="transcript-scroll" aria-busy={transcriptLoading || reading.waiting} {...props(styles.scroll, showJump && styles.readingHistory, firstPrompt && styles.emptyScroll)}>
            {transcriptLoading && pending.length === 0 ? <div {...props(page.column, styles.messagePlaceholder)}><LoadingSkeleton kind="transcript" /></div> : null}
            {reading.waiting ? (
              <div {...props(page.column, styles.messagePlaceholder)}><p role="status" {...props(styles.notice)}>{t('transcript.loading')}</p></div>
            ) : MessageList && (hasMessages || transcriptWindow.start || transcriptWindow.apart) ? (
              <div ref={observeContent} {...props(page.column, styles.messageGutters)} style={{ minHeight: reading.previewHeight }}>
                <div {...props(styles.messages)}>
                  {history && base > 0 ? <HistoryEdgeSpace /> : null}
                  {transcriptWindow.start ? <HistoryEdge side="start" root={scrollRef} {...transcriptWindow.start} onLoad={transcriptWindow.start.load} /> : null}
                  {snapshot && !archived && !activeSession?.shared ? <FirstMemory session={snapshot.session} onVisit={id => selectSession(id, true)} /> : null}
                  <PreviewContext value={previewContext}>
                    <ReplyEditsContext value={{ current: view?.currentAnswer, resolving: !ready || running || !!load.reconnecting,
                      busy: answerBusy, refresh: reload, preview: edits, stage: next => {
                      if (!isCurrent()) {return}
                      setEdits(next)
                      if (next) {composerInput.current?.focus()}
                    } }}>
                      <MessageList view={transcriptWindow.view ?? emptyTranscript} sessionId={sessionId} base={transcriptWindow.base}
                        {...(!transcriptWindow.apart && { awaiting: awaitingResponse, retry: item => void retrySubmission(item), ...(pending.length > 0 && { pending }) })}
                        restore={editorDisabled || !!edits || !!prompt || !!attachments.length ? undefined : item => {
                          if (!item.edit || !isCurrent()) {return}
                          replaceDraft(item.text)
                          setAttachments(item.files)
                          setEdits({ text: item.edit.preview, answerEdit: item.edit.answerEdit })
                          recover(item)
                          composerInput.current?.focus()
                        }} />
                    </ReplyEditsContext>
                  </PreviewContext>
                  {transcriptWindow.end ? <HistoryEdge side="end" root={scrollRef} {...transcriptWindow.end} onLoad={transcriptWindow.end.load} /> : null}
                </div>
              </div>
            ) : null}
          </div>
          {location && HistoryMatchView ? <PreviewContext value={previewContext}><HistoryMatchView key={`${location.highlight.messageId}:${location.highlight.messageSlot}:${location.highlight.stepId}:${location.highlight.slot}:${location.highlight.range.start}`} location={location} /></PreviewContext> : null}
          {!location && !firstPrompt && hasMessages && !reading.waiting ? <ScrollRail container={scrollRef} onJump={scrollToTurn} /> : null}
          {!location && !firstPrompt && hasMessages && (reading.waiting || reading.previewHeight || showJump) ? (
            <div {...props(styles.jumpWrap)}>
              <Button
                variant="line"
                aria-label={running ? t('transcript.jumpToLatestLive') : t('transcript.jumpToLatest')}
                title={running ? t('transcript.jumpToLatestLive') : t('transcript.jumpToLatest')}
                data-testid="jump-to-latest"
                data-streaming={running ? 'true' : 'false'}
                style={[styles.jumpButton, running && styles.jumpButtonLive]}
                onClick={jumpToLatest}
              >
                {running ? (
                  <span aria-hidden="true" data-testid="jump-live-indicator" {...props(styles.jumpLive)}>
                    <Spinner pattern="pulse" />
                  </span>
                ) : null}
                <Icon name="arrow-down" size={20} tone="inherit" />
              </Button>
            </div>
          ) : null}
        </div>
        <p data-testid="ask-live" role="status" aria-live="polite" {...props(visuallyHidden.root)}>
          {typeof announcement === 'string' ? announcement : announcement.status && t(announcement.status)}
        </p>

        <footer {...props(page.column, styles.footer, firstPrompt && styles.entryFooter)}>
          {firstPrompt ? (
            <div aria-live="polite" {...props(styles.entryHeading)}>
              <h1 ref={entryTitle} tabIndex={-1} data-testid="empty-state" {...props(styles.entryTitle)}>
                <span title={activeLabel} {...props(styles.entryLabel)}>
                  {activeLabel}
                </span>
              </h1>
            </div>
          ) : null}
          <div {...props(styles.writingArea)}>
            {firstPrompt ? (
              <div {...props(styles.projectBar)}>
                {sessionId === undefined && (activeProject || (projectList?.length === 0 && currentProject === '.')) ? (
                  <ProjectMemory key={`memory:${currentProject}`} project={currentProject} disabled={starting} open={panel === 'memory'} onVisit={visitSource}
                    onOpenChange={open => setProjectPanel(open ? { project: currentProject, kind: 'memory' } : undefined)} />
                ) : null}
                {sessionId === undefined && unsent.rows.length > 0 ? (
                  <UnsentDialog key={currentProject} rows={unsent.rows} discard={(id) => leaveNotice(unsent.rows.length === 1, () => unsent.discard(id))} />
                ) : null}
              </div>
            ) : null}
            <AskStack asks={asks} onAnswer={answer} autoFocus={focusAsk} />
            {deleted && deleted.id === sessionId ? null : deleted ? <DeletedNotice key={deleted.id} since={deleted.at} text={t('session.deleted', { title: deleted.label })} onUndo={undoDelete} onExpire={(heldFocus) => leaveNotice(heldFocus, () => trash.dismiss(deleted.id))} />
              : trash.goneAt === undefined ? null : <DeletedNotice key="gone" since={trash.goneAt} text={t('session.gone')} onExpire={(heldFocus) => leaveNotice(heldFocus, () => trash.setGone(false))} />}
            <div data-testid="chat-status" role={hostError || notices.some((notice) => notice.kind === 'error') ? 'alert' : 'status'} {...props(styles.footerLines)}>
              {hostError ? (
                <div {...props(styles.status)}>
                  <span {...props(styles.error)}>{hostError}</span>
                  <Button data-testid="restart-pi" onClick={reload}>
                    <Icon name="rotate-ccw" />
                    {t('common.restart')}
                  </Button>
                </div>
              ) : null}
              {awaitingProject && draft.trim() !== '' && !agentRestarting ? (
                listFailed ? <div {...props(styles.status)}>
                  <span {...props(styles.error)}>{t('session.projectsFailed')}</span>
                  <Button onClick={() => { setListFailed(false); loadProjects() }}>{t('common.retry')}</Button>
                </div> : <p {...props(styles.notice)}>{t('session.loadingProjects')}</p>
              ) : null}
              {sessionId === undefined && unsent.full ? <p {...props(styles.notice)}>{t('unsent.full')}</p> : null}
              {agentRestarting ? (
                <p data-testid="agent-restarting" {...props(styles.notice)}>
                  {t('status.agentRestarting')}
                </p>
              ) : null}
              {view?.retry ? (
                <p {...props(styles.notice)}>
                  {t('status.retrying', { attempt: view.retry.attempt, max: view.retry.maxAttempts, error: view.retry.errorMessage })}
                </p>
              ) : null}
              {view?.compacting ? <p {...props(styles.notice)}>{t('status.compacting')}</p> : null}
              {view && view.queue.steering.length + view.queue.followUp.length > 0 ? (
                <p data-testid="queued" {...props(styles.notice)}>
                  {t('status.queued', { items: [...view.queue.steering, ...view.queue.followUp].join(' · ') })}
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
            {startError ? <div role="alert" {...props(styles.status)}>{startError}<Button disabled={referenceConflict} onClick={() => send()}>{t('common.retry')}</Button></div> : null}
            {ready && sessionId && !snapshot?.session.shared ? (
              <SessionActivity key={sessionId} session={sessionId} running={executing} computer={settings?.computer} />
            ) : null}
            <Composer
              sessionId={sessionId}
              inputRef={composerInput}
              fileScope={fileScope}
              references={references}
              onReference={hadContent ? undefined : addReference}
              onRemoveReference={(path) => setReferences((paths) => paths.filter((item) => item !== path))}
              edits={edits?.text}
              onRemoveEdits={() => setEdits(undefined)}
              sendDisabled={editorDisabled || awaitingProject || sending || referenceConflict || blockedEdit}
              disabled={editorDisabled}
              focusRequest={focusRequest}
              attachments={attachments}
              error={stale ? t('compose.staleEdits') : conflictMessage ?? composerError}
              stats={stats}
              extensions={extensions}
              speed={speed}
              onAttach={(files) => {
                if (sessionId !== undefined && !isCurrent()) {return}
                setComposerError(undefined)
                setAttachments((current) => [...current, ...files])
              }}
              onRemoveAttachment={(index) => {
                setComposerError(undefined)
                setAttachments((current) => current.filter((_, at) => at !== index))
              }}
              value={sessionId === undefined || loaded ? draft : history?.draft ?? ''}
              onChange={(text) => {if (sessionId === undefined || isCurrent()) {setDraft(text)}}}
              onSend={(behavior) => void send(behavior)}
              onStop={stop}
              running={running || Boolean(view?.bash)}
              model={transcript?.state.model ?? startModel}
              thinkingLevel={transcript?.state.thinkingLevel ?? startThinking}
              thinkingLevels={transcript?.state.thinkingLevels ?? startModel?.thinkingLevels}
              choices={choices ?? (sessionId === undefined && settings ? { models: settings.models, commands: [] } : rememberedChoices)}
              onLoadChoices={loadChoices}
              onModelChange={changeModel}
              onThinkingChange={changeThinking}
              onCommand={runCommand}
            />
            {widgets.some(([, widget]) => widget.placement === 'belowEditor') ? (
              <div {...props(styles.footerLines)}>
                {widgets
                  .filter(([, widget]) => widget.placement === 'belowEditor')
                  .map(([key, widget]) => (
                    <pre key={key} data-testid="widget" {...props(styles.widget)}>
                      {widget.lines.join('\n')}
                    </pre>
                  ))}
              </div>
            ) : null}
            <div data-testid={statuses.length > 0 ? 'statuses' : undefined} {...props(styles.statuses)}>
              {startStatus ? (
                <p data-testid="start-status" {...props(styles.entryStatus)}>
                  <span aria-hidden="true"><Spinner pattern="pulse" /></span>
                  {startStatus}
                </p>
              ) : null}
              {statuses.map(([key, text]) => <span key={key}>{text}</span>)}
            </div>
          </div>
          {firstPrompt ? <div {...props(styles.recentSlot, sessionId === undefined && styles.homeSlot)}>
            {sessionId === undefined && projectList !== undefined && (routeProject === undefined || activeProject || (routeProject === '.' && projectList.length === 0)) ? (
              <HomeWork key={routeProject ?? ''} project={routeProject} recent={recentWork} disabled={starting} open={panel === 'work'}
                onOpenChange={open => setProjectPanel(open ? { project: routeProject ?? '', kind: 'work' } : undefined)}
                onVisit={visitSource}
                onReturn={() => {
                  if (desk()) {setFocusRequest(count => (count ?? 0) + 1)}
                  else {entryTitle.current?.focus()}
                }} />
            ) : recentWork}
          </div> : null}
        </footer>
      </main>
      </Pane>
      {filePanel && !stacked && <>
        <PaneDivider label={t('nav.resizeFiles')} style={fullFiles && styles.obscured} />
        <Pane id="files-pane" defaultSize={fileSize} minSize={size.filesPaneMin} className={props(styles.pane).className}>
          {filePanel}
        </Pane>
      </>}
      </PaneGroup>
      </Pane>
      </PaneGroup>

      {follow && snapshot ? <FollowUpsDialog key={activeId} snapshot={snapshot} activity={activity} close={closeFollowUps} /> : null}
      {sharingId === activeId && sharingId ? <ShareSessionDialog id={sharingId} shared={!!(activeSession ?? snapshot?.session)?.shared} close={() => setSharingId(undefined)} /> : null}
      {filePanel && stacked ? (
        <Dialog fullScreen open title={t('nav.files')} closeLabel={preview?.target ? undefined : t('nav.closeFiles')} onOpenChange={(open) => { if (!open) {closePreview()} }}>
          {filePanel}
        </Dialog>
      ) : null}

      <CommandMenu open={commandsOpen} onOpenChange={setCommandsOpen} commands={{ chat: chatCommands, app: appCommands, sessions: sessionCommands }}
        scope={fileScope} openFile={path => openPreview({ path })} computer={!!settings?.computer} showSettings={showSettings}
        projects={commandsOpen ? projects.map(project => ({
          value: `project:${project.id}`, label: project.name, icon: 'folder', run: () => {
            selectScope(project.id)
            if (stacked) {setSheetOpen(true)} else {setCollapsed(false)}
          },
        })) : []} />
      {deleteTarget ? <DeleteProjectDialog project={deleteTarget} cancelRef={cancelDeleteProject} close={() => {
        setDeleteTarget(null)
        if (stacked) {setSheetOpen(true)}
      }} removed={() => {
        const { stillCreating } = unsent.removeProject(deleteTarget.id)
        setProjects((current) => current?.filter((item) => item.id !== deleteTarget.id))
        forget('projects')
        setDeleteTarget(null)
        if (activeScope === deleteTarget.id) {
          rail.setScopePreference(allProjects)
          setScope(allProjects)
        }
        if (parked?.project === deleteTarget.id) {setParked(undefined)}
        if (currentProject === deleteTarget.id) {
          if (resumed) {
            setResumed(undefined)
            replaceDraft('')
            setAttachments([])
          }
          if (!stillCreating) {creation.current++}
          setCreated(undefined)
          setStartError(undefined)
          setSheetOpen(false)
          void navigate({ to: '/', search: {}, replace: true })
        }
      }} /> : null}
      <Dialog
        panel
        open={newProjectOpen}
        onOpenChange={setNewProjectOpen}
        title={t('session.newProjectTitle')}
        testIds={{ popup: 'new-project-dialog' }}
      >
        <form onSubmit={(event) => void createProject(event)} {...props(styles.dialogForm)}>
          <TextInput
            label={t('common.name')}
            placeholder={t('session.projectNamePlaceholder')}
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
            <Button type="button" style={decision.button} data-testid="new-project-cancel" onClick={() => setNewProjectOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" variant="fill" style={decision.primary} data-testid="new-project-submit" disabled={creatingProject}>
              {t('common.create')}
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
    {settingsNav.panel && <Suspense fallback={<p role="status" {...props(page.column, page.document)}>{t('common.loading')}</p>}>
      <SettingsPage location={settingsNav.panel} show={settingsNav.show} close={settingsNav.close} back={settingsNav.back} onChange={setSettings} />
    </Suspense>}
    </>
  )
}
