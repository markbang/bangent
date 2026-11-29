import { Button, Icon, IconButton, Menu, Sheet, TextInput, visuallyHidden } from '@bangent/ui'
import { border, breakpoint, color, size, space, type } from '@bangent/ui/tokens.stylex'
import { useChat } from '@ai-sdk/react'
import { formatCursor, paths, runIdHeader } from '@bangent/sdk'
import * as stylex from '@stylexjs/stylex'
import { useNavigate } from '@tanstack/react-router'
import { DefaultChatTransport, type FileUIPart } from 'ai'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { BrandMark } from '../brand-mark'
import { page } from '../page-styles'
import { AttachmentUploadError, oversizeMessage, uploadAttachment } from './attachments-client'
import { ApprovalStack, type ApprovalResolution } from './approval-row'
import { ChangesPanel } from './changes-panel'
import {
  approvalForComposer,
  approvalPartIds,
  approvalsFromMessages,
  createApproval,
  enqueueApproval,
  resolveApproval,
  type ApprovalAction,
  type ApprovalQueue,
  type ApprovalRequest,
} from './approvals'
import { answerApproval } from './approvals-client'
import { Composer, type SandboxCommand } from './composer'
import { defaultModel } from './composer-model'
import { ConversationList, sessionLabel, type SandboxState, type Session } from './conversation-list'
import { MessageList } from './message-list'
import { useSessionAutosave } from './session-autosave'
import * as sessionsApi from './sessions-client'
import { themeActionLabel, ThemeToggle, useTheme } from './theme-toggle'
import { apiFetch } from '../api-fetch'
import { signOut } from '../auth/auth-client'

const styles = stylex.create({
  shell: {
    display: 'grid',
    gridTemplateColumns: { default: `${size.sessionRail} minmax(0, 1fr)`, [breakpoint.stack]: 'minmax(0, 1fr)' },
    height: '100dvh',
    overflow: 'hidden',
  },
  shellCollapsed: {
    gridTemplateColumns: 'minmax(0, 1fr)',
  },
  sidebar: {
    display: { default: 'flex', [breakpoint.stack]: 'none' },
    flexDirection: 'column',
    gap: space.xl,
    minWidth: 0,
    minHeight: 0,
    overflowY: 'auto',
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
  sessionsHeading: {
    margin: 0,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    fontWeight: type.controlWeight,
    color: color.ink3,
  },
  sessions: {
    display: 'flex',
    flexDirection: 'column',
    flexGrow: 1,
    gap: space.sm,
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
})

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

const moreActions = { rename: 'Rename session', delete: 'Delete session', settings: 'Settings', signOut: 'Sign out' } as const

function useRunTransport(model: string) {
  const runIdRef = useRef<string | undefined>(undefined)
  const modelRef = useRef(model)
  modelRef.current = model
  const transport = useMemo(() => {
    const recordRunId = async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await apiFetch(input, init)
      const runId = response.headers.get(runIdHeader)
      if (runId) runIdRef.current = runId
      return response
    }
    return new DefaultChatTransport({
      api: paths.chat,
      resumeStreamIsReplay: true,
      body: () => ({ model: modelRef.current }),
      // Bun's global types add `fetch.preconnect`; the transport only ever calls it.
      fetch: recordRunId as typeof fetch,
      prepareReconnectToStreamRequest: () => {
        const runId = runIdRef.current
        if (!runId) throw new Error('There is no run to resume in this conversation.')
        return { api: `${paths.run(runId)}?cursor=${encodeURIComponent(formatCursor({ runId, seq: 0 }))}` }
      },
    })
  }, [])
  return { transport, runIdRef }
}

/** Keeps the scroll container pinned to the bottom while the reader is already there. */
function useStickToBottom(...dependencies: unknown[]) {
  const ref = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  useEffect(() => {
    const node = ref.current
    if (node && pinned.current) node.scrollTop = node.scrollHeight
  }, dependencies)
  const onScroll = () => {
    const node = ref.current
    if (node) pinned.current = node.scrollHeight - node.scrollTop - node.clientHeight < node.clientHeight / 4
  }
  return { ref, onScroll }
}

export function ChatPage({ sessionId }: { sessionId?: string }) {
  const navigate = useNavigate()
  const [sessions, setSessions] = useState<readonly Session[]>([])
  const [loadedId, setLoadedId] = useState<string | undefined>(undefined)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [sheetQuery, setSheetQuery] = useState('')
  const [renameSignal, setRenameSignal] = useState(0)
  const [sheetRename, setSheetRename] = useState(false)
  const [draft, setDraft] = useState('')
  const [interrupted, setInterrupted] = useState(false)
  const [approvals, setApprovals] = useState<Readonly<Record<string, ApprovalQueue>>>({})
  const [sandboxes, setSandboxes] = useState<Readonly<Record<string, SandboxState>>>({})
  const [announcement, setAnnouncement] = useState('')
  const [model, setModel] = useState(defaultModel)
  const [attachments, setAttachments] = useState<readonly File[]>([])
  const [composerError, setComposerError] = useState<string | undefined>(undefined)
  const uploading = useRef(false)
  const { transport, runIdRef } = useRunTransport(model)
  const activeId = sessionId ?? ''
  const theme = useTheme()
  const stacked = useStacked()

  const chat = useChat({
    id: sessionId,
    transport,
    onFinish: ({ isAbort }) => {
      if (!isAbort) setInterrupted(false)
    },
  })
  const chatRef = useRef(chat)
  chatRef.current = chat
  /** Request ids of agent approvals already queued, or loaded with a saved transcript and so no longer waiting. */
  const seenApprovals = useRef(new Set<string>())

  const streaming = chat.status === 'submitted' || chat.status === 'streaming'
  const failed = chat.status === 'error'
  const ready = sessionId !== undefined && loadedId === sessionId
  const autosave = useSessionAutosave(sessionId, { messages: chat.messages, draft, model }, ready && !streaming)
  const queue = approvals[activeId] ?? []
  const firstPrompt = ready && chat.messages.length === 0 && queue.length === 0
  const scroll = useStickToBottom(chat.messages, queue)
  const visibleSessions = sessions.filter((session) => session.hasMessages || session.id === activeId)
  const activeSession = sessions.find((session) => session.id === activeId)
  const activeTitle = activeSession?.title ?? ''
  const activeLabel = activeSession ? sessionLabel(activeSession.title, activeSession.hasMessages) : ''
  const sandboxState = sandboxes[activeId] ?? 'running'

  const goTo = (id: string, replace = false) => navigate({ to: '/s/$sessionId', params: { sessionId: id }, replace })

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      await autosave.flush()
      if (cancelled) return
      if (sessionId === undefined) {
        const list = await sessionsApi.listSessions()
        const target = list.find((entry) => entry.hasMessages) ?? (await sessionsApi.createSession())
        if (!cancelled) await goTo(target.id, true)
        return
      }
      const [list, state] = await Promise.all([sessionsApi.listSessions(), sessionsApi.getSession(sessionId)])
      if (cancelled) return
      if (!state) {
        const fallback = list.find((entry) => entry.hasMessages) ?? (await sessionsApi.createSession())
        if (!cancelled) await goTo(fallback.id, true)
        return
      }
      for (const id of approvalPartIds(state.messages)) seenApprovals.current.add(id)
      chatRef.current.setMessages(state.messages)
      // Unqualified ids saved by the demo picker never selected a Pi model.
      const selection = state.model.includes('/') ? state.model : defaultModel
      autosave.markLoaded(sessionId, { messages: state.messages, draft: state.draft, model: selection })
      setSessions(list)
      setDraft(state.draft)
      setModel(selection)
      setLoadedId(sessionId)
    }
    load().catch((error: unknown) => console.warn('Loading sessions failed', error))
    return () => {
      cancelled = true
    }
  }, [sessionId])

  const selectSession = (id: string) => {
    if (id !== activeId) {
      runIdRef.current = undefined
      setInterrupted(false)
      setAttachments([])
      setComposerError(undefined)
      void goTo(id)
    }
    setSheetOpen(false)
  }

  const newSession = async () => {
    const session = await sessionsApi.createSession()
    setSessions((current) => [{ ...session, hasMessages: false }, ...current.filter((entry) => entry.id !== session.id)])
    selectSession(session.id)
  }

  const enqueue = (request: ApprovalRequest) => {
    const sessionId = request.action.sessionId
    setApprovals((current) => ({ ...current, [sessionId]: enqueueApproval(current[sessionId] ?? [], request) }))
  }

  useEffect(() => {
    if (!ready) return
    for (const request of approvalsFromMessages(chat.messages, activeId, seenApprovals.current)) {
      seenApprovals.current.add(request.id)
      enqueue(request)
    }
  }, [chat.messages, ready, activeId])

  const ask = (action: ApprovalAction) => {
    setSheetOpen(false)
    enqueue(createApproval(action, crypto.randomUUID()))
  }

  const deleteSession = async (id: string) => {
    autosave.discard(id)
    await sessionsApi.deleteSession(id)
    const remaining = sessions.filter((session) => session.id !== id)
    setSessions(remaining)
    setApprovals(({ [id]: _removed, ...rest }) => rest)
    setSandboxes(({ [id]: _removed, ...rest }) => rest)
    if (id !== activeId) return
    const next = remaining.find((session) => session.hasMessages)
    if (next) return selectSession(next.id)
    const created = await sessionsApi.createSession()
    setSessions((current) => [{ ...created, hasMessages: false }, ...current])
    selectSession(created.id)
  }

  const execute = (action: ApprovalAction) => {
    switch (action.kind) {
      case 'delete-session':
        return void deleteSession(action.sessionId).catch((error: unknown) => console.warn('Deleting the session failed', error))
      case 'pause-sandbox':
        return setSandboxes((current) => ({ ...current, [action.sessionId]: 'paused' }))
      case 'destroy-sandbox':
        return setSandboxes((current) => ({ ...current, [action.sessionId]: 'destroyed' }))
      case 'run-command':
        // A `$ <command>` typed in the composer is not run; the agent's own commands are answered in `resolve`.
        return
    }
  }

  const resolve = (request: ApprovalRequest, status: ApprovalResolution) => {
    const { action } = request
    const sessionId = action.sessionId
    setApprovals((current) => ({ ...current, [sessionId]: resolveApproval(current[sessionId] ?? [], request.id, status) }))
    setAnnouncement(`${status === 'approved' ? 'Approved' : 'Cancelled'}: ${request.detail}`)
    if (action.kind === 'run-command' && action.request) {
      void answerApproval(action.request, status === 'approved').catch((error: unknown) => console.warn('Answering the approval failed', error))
      return
    }
    if (status === 'approved') execute(action)
  }

  const replaceSession = (session: sessionsApi.SessionSummary) =>
    setSessions((current) => current.map((entry) => (entry.id === session.id ? { ...entry, ...session } : entry)))

  const markHasMessages = (id: string) =>
    setSessions((current) => current.map((entry) => (entry.id === id && !entry.hasMessages ? { ...entry, hasMessages: true } : entry)))

  const titleFromMessage = (id: string, text: string) =>
    sessionsApi
      .autoTitleSession(id, text)
      .then((session) => {
        if (session) replaceSession(session)
      })
      .catch((error: unknown) => console.warn('Titling the session failed', error))

  const renameSession = (id: string, title: string) =>
    void sessionsApi
      .renameSession(id, title)
      .then(replaceSession)
      .catch((error: unknown) => console.warn('Renaming the session failed', error))

  /** Uploads every picked file; on failure shows why and returns undefined, leaving the draft as it was. */
  const uploadAll = async (id: string, picked: readonly File[]): Promise<FileUIPart[] | undefined> => {
    const oversize = picked.map(oversizeMessage).find((message) => message !== undefined)
    if (oversize) {
      setComposerError(oversize)
      return undefined
    }
    try {
      const references = await Promise.all(picked.map((file) => uploadAttachment(id, file)))
      return references.map(({ mediaType, filename, url }) => ({ type: 'file', mediaType, filename, url }))
    } catch (error) {
      setComposerError(
        error instanceof AttachmentUploadError ? error.message : 'Uploading the attachments failed; check the connection and send again.',
      )
      return undefined
    }
  }

  const send = async () => {
    const text = draft.trim()
    if ((!text && attachments.length === 0) || streaming || !ready || uploading.current) return
    const gated = attachments.length === 0 ? approvalForComposer(text, activeId, crypto.randomUUID()) : undefined
    if (gated) {
      setDraft('')
      enqueue(gated)
      return
    }
    const id = activeId
    const picked = attachments
    let files: FileUIPart[] = []
    if (picked.length > 0) {
      uploading.current = true
      try {
        const uploaded = await uploadAll(id, picked)
        if (!uploaded) return
        files = uploaded
      } finally {
        uploading.current = false
      }
    }
    setComposerError(undefined)
    setInterrupted(false)
    setDraft('')
    setAttachments([])
    markHasMessages(id)
    if (text) void titleFromMessage(id, text)
    await chat.sendMessage(files.length > 0 ? (text ? { text, files } : { files }) : { text })
  }

  const runSandboxCommand = (command: SandboxCommand) => {
    if (command === 'pause') {
      if (sandboxState === 'running') ask({ kind: 'pause-sandbox', sessionId: activeId, title: activeTitle })
      return
    }
    if (sandboxState === 'paused') setSandboxes((current) => ({ ...current, [activeId]: 'running' }))
  }

  const stop = () => {
    setInterrupted(true)
    void chat.stop()
  }

  useEffect(() => {
    if (!sheetOpen) {
      setSheetRename(false)
      setSheetQuery('')
    }
  }, [sheetOpen])

  const closeSearch = () => {
    setSearchOpen(false)
    setQuery('')
  }

  const startRename = () => {
    if (window.matchMedia(stackQuery).matches) {
      setSheetRename(true)
      setSheetOpen(true)
    } else setRenameSignal((count) => count + 1)
  }

  const openSettings = () => void navigate({ to: '/settings' })

  const askDelete = () => ask({ kind: 'delete-session', sessionId: activeId, title: activeTitle })

  const list = (filter: string, renameOnMount = false) => (
    <ConversationList
      sessions={visibleSessions}
      query={filter}
      renameSignal={renameSignal}
      renameOnMount={renameOnMount}
      activeId={activeId}
      onSelect={selectSession}
      onRename={renameSession}
      onNew={() => void newSession().catch((error: unknown) => console.warn('Creating a session failed', error))}
      sandboxState={sandboxState}
      onPauseSandbox={() => ask({ kind: 'pause-sandbox', sessionId: activeId, title: activeTitle })}
      onDestroySandbox={() => ask({ kind: 'destroy-sandbox', sessionId: activeId, title: activeTitle })}
    />
  )

  return (
    <div data-testid="chat-page" {...stylex.props(styles.shell, collapsed && styles.shellCollapsed)}>
      {collapsed ? null : (
        <aside {...stylex.props(styles.sidebar)}>
          <div {...stylex.props(styles.sidebarHeader)}>
            <p {...stylex.props(styles.brand)}>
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
          <nav aria-labelledby="sessions-heading" {...stylex.props(styles.sessions)}>
            <h2 id="sessions-heading" {...stylex.props(styles.sessionsHeading)}>
              Sessions
            </h2>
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
                  if (event.key === 'Escape') closeSearch()
                }}
              />
            ) : null}
            {list(query)}
          </nav>
        </aside>
      )}

      <main aria-busy={!ready} {...stylex.props(styles.main)}>
        <header {...stylex.props(page.column, styles.header)}>
          <div {...stylex.props(styles.mobileOnly)}>
            <Sheet
              side="start"
              trigger={<IconButton name="panel-left" size={20} label="Open sessions" />}
              title="Sessions"
              closeLabel="Close"
              open={sheetOpen}
              onOpenChange={setSheetOpen}
              testIds={{ trigger: 'sessions-trigger', popup: 'sessions-sheet', close: 'sessions-close' }}
            >
              <TextInput label="Search sessions" hideLabel placeholder="Search sessions" value={sheetQuery} onChange={(event) => setSheetQuery(event.target.value)} />
              {list(sheetQuery, sheetRename)}
            </Sheet>
          </div>
          {collapsed ? (
            <div {...stylex.props(styles.desktopOnly)}>
              <IconButton label="Expand sidebar" name="panel-left" onClick={() => setCollapsed(false)} />
            </div>
          ) : null}
          {firstPrompt ? (
            <span {...stylex.props(styles.brand, !collapsed && styles.mobileOnly)}>
              <BrandMark size="small" />
              bangent
            </span>
          ) : (
            <h1 title={activeLabel} {...stylex.props(styles.title)}>{activeLabel}</h1>
          )}
          {stacked === true ? null : (
            <div {...stylex.props(styles.actions, styles.desktopOnly)}>
              <IconButton data-testid="rename-session" label={moreActions.rename} name="pencil" onClick={startRename} />
              <IconButton
                data-testid="delete-session"
                label={moreActions.delete}
                name="trash"
                tone="danger"
                onClick={askDelete}
              />
              <ThemeToggle {...theme} />
              <IconButton data-testid="open-settings" label={moreActions.settings} name="sliders" onClick={openSettings} />
            </div>
          )}
          <div {...stylex.props(styles.actions, styles.mobileOnly)}>
            {stacked === false ? null : (
              <Menu
                align="end"
                triggerTestId="more-actions"
                trigger={<IconButton label="More actions" name="more-horizontal" />}
                items={[moreActions.rename, { label: moreActions.delete, tone: 'danger' }, themeActionLabel(theme.next), moreActions.settings, moreActions.signOut]}
                onSelect={(item) => {
                  if (item === moreActions.rename) startRename()
                  else if (item === moreActions.delete) askDelete()
                  else if (item === moreActions.settings) openSettings()
                  else if (item === moreActions.signOut) void signOut()
                  else theme.toggle()
                }}
              />
            )}
          </div>
        </header>

        <div ref={scroll.ref} onScroll={scroll.onScroll} {...stylex.props(styles.scroll, firstPrompt && styles.emptyScroll)}>
          {chat.messages.length > 0 || queue.length > 0 ? (
            <div {...stylex.props(page.column, styles.messages)}>
              {chat.messages.length > 0 ? <MessageList messages={chat.messages} streaming={streaming} /> : null}
              <ApprovalStack queue={queue} onResolve={resolve} />
            </div>
          ) : null}
        </div>
        <p data-testid="approval-live" role="status" aria-live="polite" {...stylex.props(visuallyHidden.root)}>
          {announcement}
        </p>

        <footer {...stylex.props(page.column, styles.footer, firstPrompt && styles.entryFooter)}>
          {firstPrompt ? (
            <h1 data-testid="empty-state" {...stylex.props(styles.entryTitle)}>
              <BrandMark />
              <span title={activeLabel} {...stylex.props(styles.entryLabel)}>{activeLabel}</span>
            </h1>
          ) : null}
          <div {...stylex.props(styles.writingArea)}>
            {sessionId !== undefined && ready ? <ChangesPanel sessionId={sessionId} idle={!streaming} /> : null}
            <div data-testid="chat-status" role={failed ? 'alert' : 'status'} {...stylex.props(styles.status)}>
              {failed ? (
                <>
                  <span {...stylex.props(styles.error)}>{chat.error?.message ?? 'The run failed.'}</span>
                  <Button data-testid="retry-button" onClick={() => void chat.regenerate()}>
                    <Icon name="rotate-ccw" />
                    Retry
                  </Button>
                </>
              ) : interrupted && !streaming ? (
                <Button data-testid="resume-button" onClick={() => void chat.resumeStream()}>
                  <Icon name="play" />
                  Resume
                </Button>
              ) : null}
            </div>
            <Composer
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
              value={draft}
              onChange={setDraft}
              onSend={() => void send()}
              onStop={stop}
              streaming={streaming}
              sessions={visibleSessions}
              model={model}
              onModelChange={setModel}
              onCommand={runSandboxCommand}
            />
          </div>
        </footer>
      </main>
    </div>
  )
}
