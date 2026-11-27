import { Button, Sheet } from '@bangent/ui'
import { border, breakpoint, color, size, space, type } from '@bangent/ui/tokens.stylex'
import { useChat } from '@ai-sdk/react'
import * as stylex from '@stylexjs/stylex'
import { DefaultChatTransport } from 'ai'
import { useEffect, useMemo, useRef, useState } from 'react'
import { BrandMark } from '../brand-mark'
import { Composer } from './composer'
import { ConversationList, type Session } from './conversation-list'
import { MessageList } from './message-list'
import { ThemeToggle } from './theme-toggle'

const demoSessions: readonly Session[] = [
  { id: 'session-editor', title: 'Editor route' },
  { id: 'session-sandbox', title: 'Sandbox template' },
  { id: 'session-wire', title: 'Chat wire' },
]

const styles = stylex.create({
  shell: {
    display: 'grid',
    gridTemplateColumns: { default: 'minmax(0, 1fr) minmax(0, 3fr)', [breakpoint.stack]: 'minmax(0, 1fr)' },
    height: '100dvh',
    overflow: 'hidden',
  },
  sidebar: {
    display: { default: 'flex', [breakpoint.stack]: 'none' },
    flexDirection: 'column',
    gap: space.xl,
    minWidth: 0,
    minHeight: 0,
    overflowY: 'auto',
    paddingBlock: space.xl,
    paddingInline: space.xl,
    borderInlineEndWidth: border.hairline,
    borderInlineEndStyle: 'solid',
    borderInlineEndColor: color.hairline,
  },
  brand: {
    display: 'flex',
    alignItems: 'center',
    gap: space.md,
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
    gap: space.sm,
    minWidth: 0,
  },
  main: {
    display: 'flex',
    flexDirection: 'column',
    minWidth: 0,
    minHeight: 0,
    height: '100dvh',
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    gap: space.lg,
    minWidth: 0,
    paddingBlock: space.md,
    paddingInline: space.xl,
    borderBottomWidth: border.hairline,
    borderBottomStyle: 'solid',
    borderBottomColor: color.hairline,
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
  scroll: {
    flexGrow: 1,
    minWidth: 0,
    minHeight: 0,
    overflowX: 'hidden',
    overflowY: 'auto',
  },
  column: {
    boxSizing: 'border-box',
    width: '100%',
    maxWidth: size.pageMax,
    minWidth: 0,
    marginInline: 'auto',
    paddingInline: space.xl,
  },
  messages: {
    paddingBlock: space.xl,
  },
  empty: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    height: '100%',
    margin: 0,
    fontSize: type.titleSize,
    lineHeight: type.titleLineHeight,
    letterSpacing: type.titleTracking,
    fontWeight: type.titleWeight,
    color: color.ink3,
  },
  footer: {
    flexShrink: 0,
    paddingBottom: space.lg,
    borderTopWidth: border.hairline,
    borderTopStyle: 'solid',
    borderTopColor: color.hairline,
  },
  status: {
    display: 'flex',
    alignItems: 'center',
    gap: space.md,
    minWidth: 0,
    minHeight: size.control,
    paddingBlock: space.sm,
  },
  error: {
    minWidth: 0,
    overflowWrap: 'anywhere',
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.bad,
  },
})

function useRunTransport() {
  const runIdRef = useRef<string | undefined>(undefined)
  const transport = useMemo(() => {
    const recordRunId = async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await fetch(input, init)
      const runId = response.headers.get('x-run-id')
      if (runId) runIdRef.current = runId
      return response
    }
    return new DefaultChatTransport({
      api: '/api/chat',
      resumeStreamIsReplay: true,
      // Bun's global types add `fetch.preconnect`; the transport only ever calls it.
      fetch: recordRunId as typeof fetch,
      prepareReconnectToStreamRequest: () => {
        const runId = runIdRef.current
        if (!runId) throw new Error('There is no run to resume in this conversation.')
        return { api: `/api/chat/${runId}?cursor=${encodeURIComponent(`${runId}:0`)}` }
      },
    })
  }, [])
  return { transport, runIdRef }
}

/** Keeps the scroll container pinned to the bottom while the reader is already there. */
function useStickToBottom(dependency: unknown) {
  const ref = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  useEffect(() => {
    const node = ref.current
    if (node && pinned.current) node.scrollTop = node.scrollHeight
  }, [dependency])
  const onScroll = () => {
    const node = ref.current
    if (node) pinned.current = node.scrollHeight - node.scrollTop - node.clientHeight < node.clientHeight / 4
  }
  return { ref, onScroll }
}

export function ChatPage() {
  const [sessions, setSessions] = useState<readonly Session[]>(demoSessions)
  const [activeId, setActiveId] = useState(demoSessions[0]!.id)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const [interrupted, setInterrupted] = useState(false)
  const { transport, runIdRef } = useRunTransport()

  const chat = useChat({
    id: activeId,
    transport,
    onFinish: ({ isAbort }) => {
      if (!isAbort) setInterrupted(false)
    },
  })

  const streaming = chat.status === 'submitted' || chat.status === 'streaming'
  const failed = chat.status === 'error'
  const scroll = useStickToBottom(chat.messages)
  const activeTitle = sessions.find((session) => session.id === activeId)?.title ?? ''

  const selectSession = (id: string) => {
    if (id !== activeId) {
      runIdRef.current = undefined
      setInterrupted(false)
      setActiveId(id)
    }
    setSheetOpen(false)
  }

  const newSession = () => {
    const session: Session = { id: `session-${crypto.randomUUID()}`, title: 'Untitled' }
    setSessions((current) => [session, ...current])
    selectSession(session.id)
  }

  const send = () => {
    const text = draft.trim()
    if (!text || streaming) return
    setInterrupted(false)
    setDraft('')
    void chat.sendMessage({ text })
  }

  const stop = () => {
    setInterrupted(true)
    void chat.stop()
  }

  const list = <ConversationList sessions={sessions} activeId={activeId} onSelect={selectSession} onNew={newSession} />

  return (
    <div data-testid="chat-page" {...stylex.props(styles.shell)}>
      <aside {...stylex.props(styles.sidebar)}>
        <p {...stylex.props(styles.brand)}>
          <BrandMark />
          bangent
        </p>
        <nav aria-labelledby="sessions-heading" {...stylex.props(styles.sessions)}>
          <h2 id="sessions-heading" {...stylex.props(styles.sessionsHeading)}>
            Sessions
          </h2>
          {list}
        </nav>
      </aside>

      <main {...stylex.props(styles.main)}>
        <header {...stylex.props(styles.header)}>
          <h1 {...stylex.props(styles.title)}>{activeTitle}</h1>
          <ThemeToggle />
          <div {...stylex.props(styles.mobileOnly)}>
            <Sheet
              triggerLabel="Sessions"
              title="Sessions"
              closeLabel="Close"
              open={sheetOpen}
              onOpenChange={setSheetOpen}
              testIds={{ trigger: 'sessions-trigger', popup: 'sessions-sheet', close: 'sessions-close' }}
            >
              {list}
            </Sheet>
          </div>
        </header>

        <div ref={scroll.ref} onScroll={scroll.onScroll} {...stylex.props(styles.scroll)}>
          {chat.messages.length === 0 ? (
            <p data-testid="empty-state" {...stylex.props(styles.empty)}>
              New session
            </p>
          ) : (
            <div {...stylex.props(styles.column, styles.messages)}>
              <MessageList messages={chat.messages} streaming={streaming} />
            </div>
          )}
        </div>

        <footer {...stylex.props(styles.footer)}>
          <div {...stylex.props(styles.column)}>
            <div data-testid="chat-status" role={failed ? 'alert' : 'status'} {...stylex.props(styles.status)}>
              {failed ? (
                <>
                  <span {...stylex.props(styles.error)}>{chat.error?.message ?? 'The run failed.'}</span>
                  <Button data-testid="retry-button" onClick={() => void chat.regenerate()}>
                    Retry
                  </Button>
                </>
              ) : interrupted && !streaming ? (
                <Button data-testid="resume-button" onClick={() => void chat.resumeStream()}>
                  Resume
                </Button>
              ) : null}
            </div>
            <Composer value={draft} onChange={setDraft} onSend={send} onStop={stop} streaming={streaming} />
          </div>
        </footer>
      </main>
    </div>
  )
}
