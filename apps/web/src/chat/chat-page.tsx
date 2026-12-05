import { Button, Dialog, Icon, IconButton, Menu, Pane, PaneDivider, PaneGroup, Sheet, Spinner, TextInput, visuallyHidden } from '@bangent/ui'
import { breakpoint, border, color, motion, pointer, radius, size, space, type } from '@bangent/ui/tokens.stylex'
import { createSessionView, modelKey } from '@bangent/sdk';
import type { CatalogModel, ChoicesAnswer, Project, ProjectList, SettingsView } from '@bangent/sdk';
import { create, keyframes, props } from '@stylexjs/stylex'
import { useNavigate } from '@tanstack/react-router'
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { FormEvent } from 'react';
import { api } from '../api'
import { BrandMark } from '../brand-mark'
import { useI18n } from '../i18n/locale'
import { page } from '../page-styles'
import { cached, forget, peek, remember } from '../request-cache'
import { warn } from '../warn'
import { isAgentRestarting, isChatAgentRestarting } from './agent-restart'
import { askId, AskStack } from './asks';
import type { Ask, AskAnswer } from './asks';
import { oversizeMessage } from './attachments-client'
import { Composer } from './composer';
import type { PiChoices } from './composer';
import type { BuiltinCommand } from './composer-model';
import { ConversationList, allProjects, orderProjects, sessionLabel } from './conversation-list'
import { downloadMarkdownFile, exportMarkdownFilename, formatSessionMarkdown } from './export-markdown'
import { FileIndex } from './file-index'
import { FilePanel, PreviewContext } from './file-preview';
import type { PreviewTarget } from './file-preview';
import { ShareSessionDialog } from './share-session-dialog'
import { LoadingSkeleton, LoadingStatus } from './loading-skeleton'
import { MessageList } from './message-list'
import { railStyles } from './rail-styles'
import { ScrollRail } from './scroll-rail'
import { ScrollThumb } from './scroll-thumb'
import { ThemeToggle, useTheme } from './theme-toggle'
import {
  distanceToBottom,
  initialThreadScrollState,
  onContentResize,
  onJumpSettled,
  onJumpToBottom,
  onPromptSubmitted,
  onSessionChange,
  onUpwardIntent,
  onViewportScroll,
  shouldAutoFollow,
  threadScrollThresholds,
} from './thread-scroll'
import type { ThreadScrollState, ViewportMetrics } from './thread-scroll'
import { useSession } from './use-session'
import { blocksOf } from './transcript'
import { clampSearchIndex, searchTranscriptBlocks, stepSearchIndex } from './transcript-search'
import { TranscriptSearchContext } from './transcript-search-context'
import { TranscriptSearchBar } from './transcript-search-bar'
import { outputSpeed } from './usage'
import { useSessionStats } from './use-session-stats'
import { useSubmissions } from './use-submissions'
import { useLiveSessions } from './session-list-provider'

const choicesOf = ({ models, commands }: ChoicesAnswer): PiChoices => ({
  models,
  commands: commands.map((command) => command.name),
})

const emptyTranscript = createSessionView()

const reducedMotion = '@media (prefers-reduced-motion: reduce)'
const reducedMotionQuery = '(prefers-reduced-motion: reduce)'

const jumpAppear = keyframes({
  '0%': { opacity: 0, transform: 'translateY(0.375rem)' },
  '100%': { opacity: 1, transform: 'translateY(0)' },
})

const styles = create({
  shell: {
    position: 'relative',
    display: 'flex',
    boxSizing: 'border-box',
    height: '100dvh',
    paddingBlockStart: 'env(safe-area-inset-top)',
    paddingInlineStart: 'env(safe-area-inset-left)',
    paddingInlineEnd: 'env(safe-area-inset-right)',
    overflow: 'hidden',
  },
  group: { width: '100%', minWidth: 0 },
  pane: { display: 'flex', flexDirection: 'column', minWidth: 0, minHeight: 0, overflow: 'hidden' },
  /** The rail belongs to the desktop layout; a phone reaches sessions from the sheet instead. */
  railOnly: {
    display: { default: 'flex', [breakpoint.stack]: 'none' },
    flexDirection: 'column',
    minWidth: 0,
    minHeight: 0,
    overflow: 'hidden',
  },
  sidebar: {
    display: { default: 'flex', [breakpoint.stack]: 'none' },
    flexDirection: 'column',
    gap: space.xl,
    minWidth: 0,
    minHeight: 0,
    overflow: 'hidden',
    paddingBlock: space.xl,
    paddingInline: space.lg,
    flexGrow: 1,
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
  railBrand: { paddingInlineStart: size.railInset },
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
  sidebarBody: {
    display: 'flex',
    flexDirection: 'column',
    flexGrow: 1,
    gap: space.md,
    minWidth: 0,
    minHeight: 0,
  },
  search: { flexShrink: 0 },
  sessionsWrap: { position: 'relative', display: 'flex', flexDirection: 'column', flexGrow: 1, minWidth: 0, minHeight: 0 },
  sessions: {
    display: 'flex',
    flexDirection: 'column',
    flexGrow: 1,
    gap: space.sm,
    minWidth: 0,
    minHeight: 0,
    overflowY: 'auto',
    overscrollBehavior: 'contain',
    scrollbarWidth: 'none',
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
    flexGrow: 1,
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
    paddingBlock: { default: space.lg, [breakpoint.compact]: 0 },
    /** Holds the height of the action icons, which only render once the session has loaded. */
    minBlockSize: {
      default: `calc(${space.lg} * 2 + ${size.iconButton})`,
      [breakpoint.compact]: size.touchTarget,
      [breakpoint.stack]: size.touchTarget,
      [pointer.coarse]: size.touchTarget,
    },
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
    /** A label that arrives late must not change the header's height. */
    minBlockSize: `calc(${type.headingSize} * ${type.headingLineHeight})`,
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
  exportFeedback: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: space.xs,
    paddingInlineEnd: space.xs,
    color: color.ink2,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    whiteSpace: 'nowrap',
  },
  exportFeedbackError: {
    color: color.bad,
  },
  archivedStrip: {
    flexShrink: 0,
    backgroundColor: color.paper,
    borderTopWidth: border.hairline,
    borderTopStyle: 'solid',
    borderTopColor: color.hairline,
    borderBottomWidth: border.hairline,
    borderBottomStyle: 'solid',
    borderBottomColor: color.hairline,
  },
  archivedBar: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: space.sm,
    paddingBlock: space.sm,
  },
  archivedLabel: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: space.sm,
    color: color.ink2,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
  },
  scroll: {
    flexGrow: 1,
    minWidth: 0,
    minHeight: 0,
    overflowX: 'hidden',
    overflowY: 'auto',
    overscrollBehavior: 'contain',
  },
  viewport: {
    position: 'relative',
    display: 'flex',
    flexDirection: 'column',
    flexGrow: 1,
    minWidth: 0,
    minHeight: 0,
  },
  jumpWrap: {
    position: 'absolute',
    insetInline: 0,
    bottom: space.md,
    display: 'flex',
    justifyContent: 'center',
    pointerEvents: 'none',
    zIndex: 2,
  },
  jumpButton: {
    pointerEvents: 'auto',
    minWidth: size.touchTarget,
    minHeight: size.touchTarget,
    paddingBlock: space.xs,
    paddingInline: space.sm,
    gap: space.sm,
    borderWidth: border.hairline,
    borderStyle: 'solid',
    borderColor: color.fieldEdge,
    borderRadius: radius.pill,
    backgroundColor: { default: color.surface, ':enabled:hover': color.surface2, ':enabled:active': color.surfacePressed },
    color: color.ink,
    animationName: { default: jumpAppear, [reducedMotion]: 'none' },
    animationDuration: motion.fast,
    animationTimingFunction: motion.ease,
  },
  jumpButtonLive: {
    paddingInline: space.md,
  },
  jumpLive: {
    display: 'inline-flex',
    alignItems: 'center',
    color: color.ink2,
  },
  emptyScroll: { display: 'none' },
  messages: {
    display: 'flex',
    flexDirection: 'column',
    gap: space.xl,
    paddingBlock: { default: space.xl, [breakpoint.compact]: space.lg },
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
    paddingBottom: { default: `max(${space.lg}, env(safe-area-inset-bottom))`, [breakpoint.compact]: `max(${space.sm}, env(safe-area-inset-bottom))` },
  },
  writingArea: {
    paddingBlockStart: { default: space.sm, [breakpoint.compact]: 0 },
  },
  projectBar: {
    display: 'flex',
    alignItems: 'center',
    minHeight: size.projectBar,
    boxSizing: 'border-box',
    paddingBottom: space.xs,
  },
  projectPicker: {
    minHeight: { default: 0, [breakpoint.compact]: size.touchTarget, [breakpoint.stack]: size.touchTarget, [pointer.coarse]: size.touchTarget },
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
    overflowX: 'auto',
    scrollbarWidth: 'none',
    whiteSpace: 'nowrap',
    minBlockSize: `calc(${type.captionSize} * ${type.captionLineHeight})`,
    marginBlockStart: space.xs,
    fontVariantNumeric: 'tabular-nums',
    gap: space.md,
    minWidth: 0,
    fontFamily: type.monoFont,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink3,
  },
  entryStatus: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: space.xs,
    margin: 0,
    fontFamily: type.font,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink2,
  },
})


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

const stackQuery = breakpoint.stack.replace(/^@media\s+/, '')

function subscribeStack(onChange: () => void): () => void {
  const media = window.matchMedia(stackQuery)
  media.addEventListener('change', onChange)
  return () => media.removeEventListener('change', onChange)
}

/** Whether the layout is stacked (mobile); desktop until hydration, so the server draws the rail it hides on a phone by CSS. */
function useStacked(): boolean {
  return useSyncExternalStore(
    subscribeStack,
    () => window.matchMedia(stackQuery).matches,
    () => false,
  )
}

function readViewportMetrics(node: HTMLDivElement): ViewportMetrics {
  return {
    scrollTop: node.scrollTop,
    scrollHeight: node.scrollHeight,
    clientHeight: node.clientHeight,
  }
}

function resolveScrollBehavior(mode: 'smooth' | 'instant'): ScrollBehavior {
  if (mode === 'instant') {return 'auto'}
  if (typeof window !== 'undefined' && window.matchMedia(reducedMotionQuery).matches) {return 'auto'}
  return 'smooth'
}

/** Keeps the scroll container strictly locked when reading history, and pinned to bottom while following live output. */
function useStickToBottom(sessionId: string | undefined, messages: unknown, streaming: unknown, bash: unknown, asks: number, pending: number) {
  const ref = useRef<HTMLDivElement>(null)
  const sessionRef = useRef(sessionId)
  const stateRef = useRef<ThreadScrollState>(initialThreadScrollState())
  const lastMetricsRef = useRef<ViewportMetrics | null>(null)
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const content = useRef<ResizeObserver | null>(null)
  const [jumpState, setJumpState] = useState<{ session: string | undefined; showJump: boolean }>({ session: sessionId, showJump: false })
  const showJump = jumpState.session === sessionId ? jumpState.showJump : false

  const clearSettleTimer = () => {
    if (settleTimerRef.current !== undefined) {
      clearTimeout(settleTimerRef.current)
      settleTimerRef.current = undefined
    }
  }

  const commit = (next: ThreadScrollState) => {
    stateRef.current = next
    const activeSession = sessionRef.current
    setJumpState((prev) => (prev.session === activeSession && prev.showJump === next.showJump ? prev : { session: activeSession, showJump: next.showJump }))
  }

  const settleJump = () => {
    clearSettleTimer()
    const node = ref.current
    if (!node || !stateRef.current.jumping) {return}
    const metrics = readViewportMetrics(node)
    if (stateRef.current.pinned && distanceToBottom(metrics) > threadScrollThresholds.repinDistance) {
      node.scrollTop = node.scrollHeight
    }
    const settled = readViewportMetrics(node)
    lastMetricsRef.current = settled
    commit(onJumpSettled(stateRef.current, settled))
  }

  const followBottom = (node: HTMLDivElement, mode: 'smooth' | 'instant') => {
    const behavior = resolveScrollBehavior(mode)
    if (behavior === 'auto') {
      clearSettleTimer()
      node.scrollTop = node.scrollHeight
      lastMetricsRef.current = readViewportMetrics(node)
      if (stateRef.current.jumping) {
        commit({ pinned: true, jumping: false, showJump: false })
      }
      return
    }
    node.scrollTo({ top: node.scrollHeight, behavior: 'smooth' })
    clearSettleTimer()
    settleTimerRef.current = setTimeout(settleJump, 450)
  }

  const syncAfterContentUpdate = useEffectEvent(() => {
    const node = ref.current
    if (!node) {return}
    if (shouldAutoFollow(stateRef.current)) {
      followBottom(node, stateRef.current.jumping ? 'smooth' : 'instant')
    } else {
      const metrics = readViewportMetrics(node)
      lastMetricsRef.current = metrics
      commit(onContentResize(stateRef.current, metrics))
    }
  })

  // A session opens at its latest message: the pin belongs to the session, not to the container it shares with the last one.
  useLayoutEffect(() => {
    sessionRef.current = sessionId
    clearSettleTimer()
    stateRef.current = onSessionChange()
    const node = ref.current
    if (node) {
      node.scrollTop = node.scrollHeight
      lastMetricsRef.current = readViewportMetrics(node)
    } else {
      lastMetricsRef.current = null
    }
  }, [sessionId])

  useLayoutEffect(() => {
    syncAfterContentUpdate()
  }, [messages, streaming, bash, asks, pending])

  const handleUpwardIntent = useEffectEvent(() => {
    const node = ref.current
    if (!node) {return}
    clearSettleTimer()
    const metrics = readViewportMetrics(node)
    lastMetricsRef.current = metrics
    commit(onUpwardIntent(stateRef.current, metrics))
  })

  const handleScrollEnd = useEffectEvent(() => {
    settleJump()
  })

  useEffect(() => {
    const node = ref.current
    if (!node) {return}
    let touchStartY: number | null = null
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY < 0) {handleUpwardIntent()}
    }
    const onTouchStart = (event: TouchEvent) => {
      touchStartY = event.touches[0]?.clientY ?? null
    }
    const onTouchMove = (event: TouchEvent) => {
      const currentY = event.touches[0]?.clientY
      if (touchStartY !== null && currentY !== undefined && currentY - touchStartY > 4) {
        handleUpwardIntent()
      }
    }
    const onTouchEnd = () => {
      touchStartY = null
    }
    const onScrollEnd = () => {
      handleScrollEnd()
    }
    node.addEventListener('wheel', onWheel, { passive: true })
    node.addEventListener('touchstart', onTouchStart, { passive: true })
    node.addEventListener('touchmove', onTouchMove, { passive: true })
    node.addEventListener('touchend', onTouchEnd, { passive: true })
    node.addEventListener('touchcancel', onTouchEnd, { passive: true })
    node.addEventListener('scrollend', onScrollEnd)
    return () => {
      clearSettleTimer()
      node.removeEventListener('wheel', onWheel)
      node.removeEventListener('touchstart', onTouchStart)
      node.removeEventListener('touchmove', onTouchMove)
      node.removeEventListener('touchend', onTouchEnd)
      node.removeEventListener('touchcancel', onTouchEnd)
      node.removeEventListener('scrollend', onScrollEnd)
    }
  }, [sessionId])

  const onScroll = () => {
    const node = ref.current
    if (!node) {return}
    const current = readViewportMetrics(node)
    const next = onViewportScroll(stateRef.current, lastMetricsRef.current, current)
    lastMetricsRef.current = current
    if (!next.jumping) {clearSettleTimer()}
    commit(next)
  }

  const toBottom = () => {
    const node = ref.current
    if (!node) {return}
    const metrics = readViewportMetrics(node)
    const { state: next, scrollMode } = onJumpToBottom(stateRef.current, metrics)
    lastMetricsRef.current = metrics
    commit(next)
    if (scrollMode !== 'none') {
      followBottom(node, scrollMode)
    }
  }

  const scrollOnSend = () => {
    const node = ref.current
    if (!node) {
      stateRef.current = initialThreadScrollState()
      return
    }
    const metrics = readViewportMetrics(node)
    const { state: next, scrollMode } = onPromptSubmitted(stateRef.current, metrics)
    lastMetricsRef.current = metrics
    commit(next)
    followBottom(node, scrollMode)
  }

  /** Releases auto-follow before programmatic navigation (e.g. search jump) so streaming never steals scroll. */
  const unlockForReading = () => {
    const node = ref.current
    if (!node) {return}
    clearSettleTimer()
    const metrics = readViewportMetrics(node)
    lastMetricsRef.current = metrics
    commit(onUpwardIntent(stateRef.current, metrics))
  }

  /** Follows the bottom when pinned and content grows (e.g. streaming or images decoding); never steals scroll when locked. */
  const observeContent = (node: HTMLDivElement | null) => {
    content.current?.disconnect()
    content.current = null
    if (!node) {return}
    const observer = new ResizeObserver(() => {
      const scroll = ref.current
      if (!scroll) {return}
      if (shouldAutoFollow(stateRef.current)) {
        followBottom(scroll, stateRef.current.jumping ? 'smooth' : 'instant')
      } else {
        const metrics = readViewportMetrics(scroll)
        lastMetricsRef.current = metrics
        commit(onContentResize(stateRef.current, metrics))
      }
    })
    observer.observe(node)
    const scroll = ref.current
    if (scroll) {observer.observe(scroll)}
    content.current = observer
  }
  useEffect(() => () => content.current?.disconnect(), [])
  return { ref, onScroll, showJump, toBottom, scrollOnSend, unlockForReading, observeContent }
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
  const { t } = useI18n()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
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
      title={t('session.deleteProjectTitle', { name: project.name })}
      description={t('session.deleteProjectBody')}>
      <form onSubmit={(event) => void submit(event)} {...props(styles.dialogForm)}>
        <TextInput label={t('session.typeToConfirm', { name: project.name })} autoFocus autoComplete="off" value={name}
          disabled={busy} onChange={(event) => setName(event.target.value)} />
        {error ? <p role="alert" {...props(styles.error)}>{error}</p> : null}
        <div {...props(styles.dialogActions)}>
          <Button type="button" disabled={busy} onClick={close}>{t('common.cancel')}</Button>
          <Button type="submit" variant="fill" disabled={busy || name !== project.name}>{t('session.deletePermanently')}</Button>
        </div>
      </form>
    </Dialog>
  )
}

const desk = () => typeof window !== 'undefined' && window.matchMedia('(pointer: fine)').matches

/** The session a pointer picked on a desk. Held outside the page, which remounts when the pick leaves the new-session page. */
let picked: string | undefined

/** The rail's project scope. Held outside the page for the same reason: the page remounts between the new-session page and a session. */
let scopePreference: string | undefined

export function ChatPage({ sessionId: routeId, project: routeProject }: { sessionId?: string; project?: string }) {
  const { t } = useI18n()
  const navigate = useNavigate()
  const [created, setCreated] = useState<string>()
  /**
   * On a desk, the new-session page and a session picked with the pointer open with the cursor in the composer; a phone waits
   * for a tap rather than raise its keyboard.
   */
  const [focusRequest, setFocusRequest] = useState<number | undefined>(() =>
    desk() && (routeId === undefined || routeId === picked) ? 0 : undefined)
  const [starting, setStarting] = useState(false)
  const [startError, setStartError] = useState<string>()
  const [settings, setSettings] = useState<SettingsView | undefined>(() => peek<SettingsView>('settings'))
  const [chosenModel, setChosenModel] = useState<CatalogModel>()
  const [chosenThinking, setChosenThinking] = useState<string>()
  const creation = useRef(0)
  const sessionId = routeId
  const { sessions, loading: sessionsLoading, rename, setView, ...rail } = useLiveSessions()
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
  const [query, setQuery] = useState('')
  const [scope, setScope] = useState(() => routeProject ?? scopePreference ?? allProjects)
  const [sheetQuery, setSheetQuery] = useState('')
  const [sharingId, setSharingId] = useState<string>()
  const [exportFeedback, setExportFeedback] = useState<{ sessionId: string | undefined; text: string; tone: 'ok' | 'error' } | null>(null)
  const exportTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [searchState, setSearchState] = useState<{
    sessionId: string | undefined
    open: boolean
    query: string
    activeIndex: number
    navRevision: number
  }>({ sessionId, open: false, query: '', activeIndex: 0, navRevision: 0 })
  const transcriptSearchInputRef = useRef<HTMLInputElement>(null)
  const transcriptSearchTriggerRef = useRef<HTMLButtonElement>(null)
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
    return peek<PiChoices>(`session:${sessionId}:choices`)
  }, [sessionId])

  const goTo = (id: string, replace = false) => navigate({ to: '/s/$sessionId', params: { sessionId: id }, replace })

  const { load, reload, loadEarlier, history } = useSession(sessionId, { onMoved: (id) => void goTo(id, true) })
  const ready = load.status === 'ready' && load.snapshot.session.id === sessionId
  const view = ready ? load.view : undefined
  const snapshot = ready ? load.snapshot : undefined
  const transcript = view ?? (load.status !== 'missing' ? history?.view : undefined)
  const transcriptLoading = sessionId !== undefined && !ready && load.status !== 'missing' && transcript === undefined
  const base = ready ? load.base : (history?.base ?? 0)
  const { pending, submit } = useSubmissions(sessionId, view?.promptReceipts, snapshot?.cursor === null ? reload : undefined, t)
  const fileIndex = useMemo(() => (sessionId ? new FileIndex((paths) => api.sessions.checkFiles(sessionId, paths)) : undefined), [sessionId])
  const cwd = snapshot?.session.cwd
  const previewContext = useMemo(
    () => (cwd !== undefined && fileIndex ? { cwd, files: fileIndex, open: openPreview } : null),
    [cwd, fileIndex],
  )
  const loaded = ready && draftFor === sessionId
  const draftSave = useDraftSave(sessionId, draft, loaded, snapshot?.draft)
  const agentRestarting = isChatAgentRestarting(sessionId, load, rail.restarting)

  useEffect(() => {
    if (agentRestarting) {return}
    void cached('projects', () => api.projects(), 300_000)
      .then((list) => setProjects(list.projects))
      .catch((error: unknown) => {
        if (!isAgentRestarting(error)) {warn('Listing projects failed', error)}
      })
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
    setChoices(undefined)
    setChosenThinking(undefined)
    setSharingId(undefined)
    setAttachments([])
    setPreview(null)
    setComposerError(undefined)
  }

  const recoverMissingSession = useEffectEvent(() => {
    if (!sessionId) {return}
    void (async () => {
      const list = await api.sessions.list({ limit: 50 })
      const fallback = list.sessions.find((entry) => !entry.archived && entry.hasMessages && entry.id !== sessionId)
      if (fallback) {await goTo(fallback.id, true)}
      else {await navigate({ to: '/', replace: true })}
    })().catch((error: unknown) => warn('Opening another session failed', error))
  })
  useEffect(() => {
    if (load.status === 'missing') {recoverMissingSession()}
  }, [load.status])

  if (snapshot && draftFor !== snapshot.session.id) {
    setDraft(snapshot.draft)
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
  const compacting = view?.compacting !== null && view?.compacting !== undefined
  const speed = view === undefined ? undefined : outputSpeed(view)
  const stats = useSessionStats(sessionId, ready && snapshot?.trust === undefined, running, compacting, view?.state.model?.id)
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
  const { ref: scrollRef, onScroll, showJump, toBottom, scrollOnSend, unlockForReading, observeContent } = useStickToBottom(sessionId, transcript?.messages, view?.streaming, view?.bash, asks.length, pending.length)
  /** Earlier pages follow one another in the background; only a page that failed asks the reader to retry it. */
  const [earlier, setEarlier] = useState<'idle' | 'loading' | 'failed'>('idle')
  const sessionsRef = useRef<HTMLElement>(null)
  const loadingEarlier = useRef(false)
  /** The scroll the reader had before an earlier page is prepended, restored once it is in the list. */
  const earlierAnchor = useRef<{ base: number; fromBottom: number } | null>(null)
  const loadOlder = useEffectEvent(() => {
    const node = scrollRef.current
    if (loadingEarlier.current || !node || load.status !== 'ready' || load.before === null) {return}
    loadingEarlier.current = true
    earlierAnchor.current = { base: load.base, fromBottom: node.scrollHeight - node.scrollTop }
    setEarlier('loading')
    void loadEarlier.current().then((loaded) => {
      loadingEarlier.current = false
      setEarlier(loaded ? 'idle' : 'failed')
    })
  })
  useEffect(() => {
    if (earlier === 'idle' && load.status === 'ready' && load.before !== null) {loadOlder()}
  }, [earlier, load])
  useLayoutEffect(() => {
    const node = scrollRef.current
    const anchor = earlierAnchor.current
    if (!node || !anchor || anchor.base === base) {return}
    node.scrollTop = node.scrollHeight - anchor.fromBottom
    earlierAnchor.current = null
  }, [base, scrollRef])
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
  const visibleSessions = sessions.filter((session) => session.archived || session.hasMessages || session.id === activeId)
  const activeSession = sessions.find((session) => session.id === activeId) ?? rail.archived.find((session) => session.id === activeId)
  const shareAction = t('nav.shareSession')
  const downloadMarkdownAction = t('nav.downloadMarkdown')
  const copyMarkdownAction = t('nav.copyMarkdown')
  const archived = rail.archivedState[activeId] ?? (activeSession ?? snapshot?.session)?.archived ?? false
  const archiveAction = archived ? t('nav.restoreSession') : t('nav.archiveSession')
  const renameAction = t('nav.renameSession')
  const deleteAction = t('nav.deleteSession')
  const activeTitle = activeSession?.title ?? snapshot?.session.title ?? ''
  const activeLabel = sessionId === undefined ? t('nav.newSession') : activeSession ? sessionLabel(activeSession.title, activeSession.hasMessages, t) : snapshot ? sessionLabel(snapshot.session.title, hasMessages, t) : ''
  useEffect(() => {
    document.title = activeLabel === '' ? 'bangent' : `${activeLabel} · bangent`
  }, [activeLabel])
  const orderedProjects = useMemo(() => orderProjects(projects), [projects])
  /** Without one in the URL, a new chat goes where the server would put it: the first project, else the workspace root. */
  const currentProject = sessionId === undefined ? (routeProject ?? orderedProjects[0]?.id ?? '.') : (snapshot?.session.project ?? '.')
  const settingsModel = settings?.models.find((entry) => modelKey(entry) === settings.model)
  /** The model and thinking level a new chat starts on: the picker's choice for this page, else the saved default. */
  const startModel = chosenModel ?? settingsModel
  const startThinking = chosenThinking ?? startModel?.thinkingLevel
  const activeProject = projects.find((project) => project.id === currentProject)
  /** A remembered scope whose project is gone falls back to every project. */
  const activeScope = projects.some((project) => project.id === scope) ? scope : allProjects
  const newChatProject = activeScope === allProjects ? currentProject : activeScope
  const newProjectAction = t('nav.newProjectEllipsis')

  /** The rail reads one page for one project and one search; the sheet is the rail on a phone, so it reads its own search. */
  const listQuery = stacked || collapsed ? sheetQuery : query
  useEffect(() => {
    setView(activeScope === allProjects ? undefined : activeScope, listQuery)
  }, [activeScope, listQuery, setView])

  const selectSession = (id: string, pointer = false) => {
    picked = pointer && desk() ? id : undefined
    if (picked !== undefined) {setFocusRequest((count) => (count ?? 0) + 1)}
    creation.current++
    setCreated(undefined)
    setStartError(undefined)
    if (id !== activeId) {
      draftSave.flush()
      void goTo(id)
    }
    setSheetOpen(false)
  }

  const newSession = (project?: string) => {
    const target = project ?? newChatProject
    creation.current++
    draftSave.flush()
    setCreated(undefined)
    setStartError(undefined)
    setStarting(false)
    setDraft('')
    setAttachments([])
    setDraftFor(undefined)
    setLocalAsks([])
    setPreview(null)
    setChoices(undefined)
    setSheetOpen(false)
    setComposerError(undefined)
    if (sessionId === undefined) {setFocusRequest((count) => (count ?? 0) + 1)}
    void navigate({ to: '/', search: target === '.' ? {} : { project: target } })
  }

  const switchProject = async (project: string) => {
    if (hasMessages) {return}
    setComposerError(undefined)
    selectScope(project)
    if (sessionId === undefined) {
      setCreated(undefined)
      setStartError(undefined)
      setFocusRequest((count) => (count ?? 0) + 1)
      return
    }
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

  /**
   * The rail's scope is a way of looking, not a property of the session: it never moves a session between projects. On the
   * new-session page it also points the composer at what the rail shows, so one message goes there. Changing the session's
   * own project comes back through here, so the rail never hides the conversation it is showing.
   */
  const selectScope = (next: string) => {
    scopePreference = next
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
    setCreatingProject(true)
    setProjectError(undefined)
    const moveCurrent = ready && !hasMessages && sessionId !== undefined
    const created = await api.createProject({ name: trimmed }).catch((error: unknown) => {
      setProjectError(message(error))
      return undefined
    })
    if (created !== undefined) {
      forget('projects')
      setProjects((current) => [...current.filter((entry) => entry.id !== created.id), created].sort((a, b) => a.name.localeCompare(b.name)))
      setNewProjectOpen(false)
      setProjectName('')
      scopePreference = created.id
      setScope(created.id)
      if (moveCurrent) {await switchProject(created.id)}
      else {newSession(created.id)}
    }
    setCreatingProject(false)
  }

  const deleteSession = async (id: string) => {
    await api.sessions.delete(id)
    forget(`session:${id}:`)
    const remaining = sessions.filter((session) => session.id !== id)
    if (id !== activeId) {return}
    const next = remaining.find((session) => !session.archived && session.hasMessages)
    if (next) {return selectSession(next.id)}
    newSession(currentProject !== '.' ? currentProject : undefined)
  }

  const loadChoices = () => {
    if (sessionId === undefined || !ready || snapshot?.cursor === null) {return}
    const id = sessionId
    void cached(`session:${id}:choices`, async () => choicesOf(await api.sessions.choices(id)), 60_000)
      .then((result) => {
        if (sessionRef.current !== id) {return}
        setChoices(result)
      })
      .catch((error: unknown) => {
        if (isAgentRestarting(error)) {return}
        warn('Asking Pi for its models and commands failed', error)
        if (sessionRef.current === id) {setChoices(null)}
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
    setAnnouncement(reply.kind === 'confirm' ? (reply.confirmed ? t('session.confirmed') : t('session.cancelled')) : t('session.answered'))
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

  const askDelete = () => ask({ kind: 'confirm', id: `delete:${activeId}`, question: t('session.deleteQuestion'), detail: activeTitle, confirm: t('common.delete') })

  useEffect(() => () => {
    if (exportTimer.current !== null) {
      clearTimeout(exportTimer.current)
      exportTimer.current = null
    }
  }, [])

  const visibleExportFeedback = exportFeedback?.sessionId === sessionId ? exportFeedback : null

  const showExportFeedback = (text: string, tone: 'ok' | 'error' = 'ok') => {
    if (exportTimer.current !== null) {clearTimeout(exportTimer.current)}
    const targetSession = sessionId
    setExportFeedback({ sessionId: targetSession, text, tone })
    exportTimer.current = setTimeout(() => {
      exportTimer.current = null
      setExportFeedback(null)
    }, tone === 'error' ? 3000 : 2000)
  }

  const resolveFullExportView = async () => {
    if (!ready || sessionId === undefined || load.status !== 'ready') {return undefined}
    const pages = [load.view.messages]
    let cursor = load.before
    for (let count = 0; cursor !== null && count < 50; count++) {
      const page = await api.sessions.history(sessionId, cursor, { compact: true })
      pages.unshift(page.messages)
      cursor = page.before
    }
    return { ...load.view, messages: pages.flat() }
  }

  const exportTitle = activeTitle !== '' ? activeTitle : activeLabel

  const downloadMarkdown = () => {
    if (!ready || load.status !== 'ready') {return}
    const filename = exportMarkdownFilename(exportTitle)
    if (load.before === null) {
      downloadMarkdownFile(filename, formatSessionMarkdown({ title: exportTitle, view: load.view, t }))
      return
    }
    void resolveFullExportView()
      .then((fullView) => {
        if (!fullView) {return}
        downloadMarkdownFile(filename, formatSessionMarkdown({ title: exportTitle, view: fullView, t }))
      })
      .catch((error: unknown) => warn('Exporting Markdown failed', error))
  }

  const writeMarkdownToClipboard = (markdown: string) => {
    try {
      void navigator.clipboard
        .writeText(markdown)
        .then(() => showExportFeedback(t('export.copied')))
        .catch((error: unknown) => {
          warn('Copying Markdown failed', error)
          showExportFeedback(t('export.copyFailed'), 'error')
        })
    } catch (error) {
      warn('The clipboard is unavailable', error)
      showExportFeedback(t('export.copyFailed'), 'error')
    }
  }

  const copyMarkdown = () => {
    if (!ready || load.status !== 'ready') {return}
    if (load.before === null) {
      writeMarkdownToClipboard(formatSessionMarkdown({ title: exportTitle, view: load.view, t }))
      return
    }
    void resolveFullExportView()
      .then((fullView) => {
        if (!fullView) {return}
        writeMarkdownToClipboard(formatSessionMarkdown({ title: exportTitle, view: fullView, t }))
      })
      .catch((error: unknown) => {
        warn('Copying Markdown failed', error)
        showExportFeedback(t('export.copyFailed'), 'error')
      })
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
        return void api.sessions
          .clone(id)
          .then((session) => void goTo(session.id))
          .catch(failed)
      case 'fork':
        return void api.sessions
          .forkPoints(id)
          .then((points) => {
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
    const attempt = ++creation.current
    setStarting(true)
    setStartError(undefined)
    const reuse = created
    const body = currentProject === '.' ? {} : { project: currentProject }
    const id = reuse ?? await api.sessions.create(body).then(({ id: made }) => made, (error: unknown) => {
      if (creation.current === attempt) {setStartError(message(error))}
      return undefined
    })
    if (id !== undefined && creation.current !== attempt && reuse === undefined) {
      void api.sessions.delete(id).catch((error: unknown) => warn('Deleting the unused session failed', error))
    }
    if (id !== undefined && creation.current === attempt) {
      setCreated(id)
      setDraft('')
      setAttachments([])
      void submit({ id: crypto.randomUUID(), session: id, text, files, behavior })
      await goTo(id).catch((error: unknown) => { if (creation.current === attempt) {setStartError(message(error))} })
    }
    if (creation.current === attempt) {setStarting(false)}
  }

  const send = (behavior?: 'followUp') => {
    const text = draft.trim()
    const busy = sessionId === undefined ? starting : !loaded
    if ((!text && attachments.length === 0) || busy) {return}
    const oversize = attachments.map((file) => oversizeMessage(file, t)).find(Boolean)
    if (oversize) {return setComposerError(oversize)}
    setComposerError(undefined)
    if (sessionId === undefined) {
      void startSession(text, attachments, behavior)
      return
    }
    setHiddenNotices(new Set(view?.notices.map((notice) => notice.id)))
    setDraft('')
    setAttachments([])
    scrollOnSend()
    void submit({ id: crypto.randomUUID(), session: sessionId, text, files: attachments, behavior })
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
    } else {setRenameSignal((count) => count + 1)}
  }

  const renameSession = (id: string, title: string) =>
    void rename(id, title).catch((error: unknown) => setComposerError(message(error)))

  const setSessionArchived = (id: string, nextArchived: boolean) =>
    void rail.setArchived(id, nextArchived).catch((error: unknown) => setComposerError(message(error)))

  const openSettings = () => void navigate({ to: '/settings' })
  const openUsage = () => void navigate({ to: '/usage' })

  const searchOpen = searchState.sessionId === sessionId && searchState.open && ready && hasMessages
  const transcriptQuery = searchState.sessionId === sessionId ? searchState.query : ''
  const searchNavRevision = searchState.sessionId === sessionId ? searchState.navRevision : 0
  const transcriptBlocks = useMemo(
    () => (searchOpen && transcriptQuery.trim() !== '' && transcript ? blocksOf(transcript, t, base) : []),
    [searchOpen, transcriptQuery, transcript, t, base],
  )
  const searchMatches = useMemo(
    () => (transcriptBlocks.length > 0 ? searchTranscriptBlocks(transcriptBlocks, transcriptQuery) : []),
    [transcriptBlocks, transcriptQuery],
  )
  const activeSearchIndex = clampSearchIndex(searchState.sessionId === sessionId ? searchState.activeIndex : 0, searchMatches.length)
  const activeSearchMatch = activeSearchIndex >= 0 ? searchMatches[activeSearchIndex] : undefined
  const transcriptSearchContext = useMemo(
    () => (searchOpen && transcriptQuery.trim() !== ''
      ? { query: transcriptQuery, activeMatch: activeSearchMatch, navRevision: searchNavRevision }
      : null),
    [searchOpen, transcriptQuery, activeSearchMatch, searchNavRevision],
  )

  const openTranscriptSearch = () => {
    if (!ready || !hasMessages) {return}
    setSearchState((current) => (current.sessionId === sessionId && current.open
      ? current
      : {
          sessionId,
          open: true,
          query: current.sessionId === sessionId ? current.query : '',
          activeIndex: 0,
          navRevision: (current.sessionId === sessionId ? current.navRevision : 0) + 1,
        }))
    requestAnimationFrame(() => {
      transcriptSearchInputRef.current?.focus({ preventScroll: true })
      transcriptSearchInputRef.current?.select()
    })
  }

  const closeTranscriptSearch = () => {
    setSearchState({ sessionId, open: false, query: '', activeIndex: 0, navRevision: 0 })
    requestAnimationFrame(() => transcriptSearchTriggerRef.current?.focus({ preventScroll: true }))
  }

  const updateTranscriptQuery = (nextQuery: string) => {
    setSearchState((current) => ({
      sessionId,
      open: true,
      query: nextQuery,
      activeIndex: 0,
      navRevision: (current.sessionId === sessionId ? current.navRevision : 0) + 1,
    }))
  }

  const stepTranscriptSearch = (delta: 1 | -1) => {
    setSearchState((current) => ({
      sessionId,
      open: true,
      query: current.sessionId === sessionId ? current.query : '',
      activeIndex: stepSearchIndex(activeSearchIndex, searchMatches.length, delta),
      navRevision: (current.sessionId === sessionId ? current.navRevision : 0) + 1,
    }))
  }

  const scrollToActiveMatch = useEffectEvent((match: NonNullable<typeof activeSearchMatch>) => {
    const container = scrollRef.current
    if (!container) {return}
    const escapedMatch = CSS.escape(match.id)
    const escapedBlock = CSS.escape(match.blockId)
    const target = container.querySelector<HTMLElement>(`[data-search-match-id="${escapedMatch}"]`)
      ?? container.querySelector<HTMLElement>(`[data-search-block-id="${escapedBlock}"]`)
    if (!target) {return}
    const scrollPre = target.closest('pre')
    if (scrollPre && scrollPre.scrollWidth > scrollPre.clientWidth) {
      const preRect = scrollPre.getBoundingClientRect()
      const targetRect = target.getBoundingClientRect()
      if (targetRect.left < preRect.left || targetRect.right > preRect.right) {
        const targetLeft = targetRect.left - preRect.left + scrollPre.scrollLeft
        scrollPre.scrollTo({
          left: Math.max(0, targetLeft - scrollPre.clientWidth / 3),
          behavior: resolveScrollBehavior('smooth'),
        })
      }
    }
    const containerRect = container.getBoundingClientRect()
    const targetRect = target.getBoundingClientRect()
    const rawTop = targetRect.top - containerRect.top + container.scrollTop - container.clientHeight / 2 + targetRect.height / 2
    const maxTop = Math.max(0, container.scrollHeight - container.clientHeight)
    const nextTop = Math.max(0, Math.min(maxTop, rawTop))
    if (container.scrollHeight - nextTop - container.clientHeight > threadScrollThresholds.repinDistance) {
      unlockForReading()
    }
    container.scrollTo({ top: nextTop, behavior: resolveScrollBehavior('smooth') })
  })

  useEffect(() => {
    if (!searchOpen || !activeSearchMatch || searchNavRevision === 0) {return}
    const frame = requestAnimationFrame(() => scrollToActiveMatch(activeSearchMatch))
    return () => cancelAnimationFrame(frame)
  }, [searchOpen, activeSearchMatch, searchNavRevision])

  const searchRef = useRef<HTMLInputElement>(null)
  const onShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (event.isComposing) {return}
    const hasModal = sheetOpen || newProjectOpen || deleteTarget !== null || sharingId !== undefined
    if (searchOpen && event.key === 'Escape' && !event.metaKey && !event.ctrlKey && !event.altKey && !hasModal) {
      event.preventDefault()
      closeTranscriptSearch()
      return
    }
    if (!event.metaKey && !event.ctrlKey && !event.altKey && event.key === '/') {
      if (ready && hasMessages && !hasModal && !isEditableTarget(event.target)) {
        event.preventDefault()
        openTranscriptSearch()
      }
      return
    }
    if (!(event.metaKey || event.ctrlKey) || event.altKey) {return}
    const key = event.key.toLowerCase()
    if (key === 'k' && !event.shiftKey) {
      event.preventDefault()
      if (stacked || collapsed) {setSheetOpen(true)}
      else {searchRef.current?.select()}
    } else if (key === 'o' && event.shiftKey) {
      event.preventDefault()
      newSession()
      setFocusRequest((count) => (count ?? 0) + 1)
    } else if (key === 'f' && event.shiftKey && ready && hasMessages) {
      event.preventDefault()
      openTranscriptSearch()
    }
  })
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onShortcut(event)
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [])

  /** Settings, usage and the theme belong to no session: they sit at the foot of the rail. */
  const globalActions = (settingsTestId: string) => (
    <div data-testid="sidebar-footer" {...props(styles.globalActions)}>
      <Button variant="quiet" data-testid={settingsTestId} style={[railStyles.item, styles.settingsButton]} onClick={openSettings}>
        <Icon name="sliders" tone="muted" />
        {t('common.settings')}
      </Button>
      <IconButton data-testid="open-usage" label={t('common.usage')} name="chart" onClick={openUsage} />
      <ThemeToggle {...theme} />
    </div>
  )

  const list = (filter: string, renameOnMount = false) => (
    <ConversationList
      projects={projects}
      sessions={visibleSessions}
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
      query={filter}
      renameSignal={renameSignal}
      renameOnMount={renameOnMount}
      activeId={activeId}
      scope={activeScope}
      onSelectScope={selectScope}
      onSelect={selectSession}
      onRename={renameSession}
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

  const notices = (view?.notices ?? []).filter((notice) => !hiddenNotices.has(notice.id))
  const hostError = view?.host.status === 'exited' ? view.host.error : undefined
  const widgets = Object.entries(view?.widgets ?? {})
  const statuses = Object.entries(view?.statuses ?? {})
  const awaitingResponse = view?.awaitingResponse === true
    && asks.length === 0 && !view.retry && !compacting && !view.bash && view.host.status !== 'exited'
  // The entry page hides the transcript, so its own progress stands under the composer instead.
  const startStatus = !firstPrompt ? undefined
    : awaitingResponse ? t('status.awaitingResponse')
    : !running && (starting || pending.some((item) => !item.error)) ? t('transcript.sending')
    : undefined

  return (
    <div data-testid="chat-page" {...props(styles.shell)}>
      <PaneGroup orientation="horizontal" className={props(styles.group).className}>
      {!collapsed && stacked === false && <Pane id="sessions-pane" defaultSize={size.sessionRail} minSize={size.paneMinHeight} maxSize="40%" className={props(styles.railOnly).className}>
        <aside {...props(styles.sidebar)}>
          <div {...props(styles.sidebarHeader)}>
            <p {...props(styles.brand, styles.railBrand)}>
              <BrandMark />
              bangent
            </p>
            <IconButton label={t('nav.collapseSidebar')} name="panel-left" onClick={() => setCollapsed(true)} />
          </div>
          <div {...props(styles.sidebarBody)}>
            <div {...props(styles.search)}>
              <TextInput
                label={t('nav.searchSessions')}
                hideLabel
                placeholder={t('nav.searchSessions')}
                testId="session-search"
                inputRef={searchRef}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {setQuery('')}
                }}
              />
            </div>
            <div {...props(styles.sessionsWrap)}>
              <nav aria-label={t('nav.sessions')} ref={sessionsRef} {...props(styles.sessions)}>
                {list(query)}
              </nav>
              <ScrollThumb container={sessionsRef} testId="session-scroll-thumb" />
            </div>
          </div>
          {globalActions('open-settings')}
        </aside>
      </Pane>}
      {!collapsed && stacked === false && <PaneDivider label={t('nav.resizeSessions')} style={styles.railOnly} />}
      <Pane id="chat-pane" minSize={size.chatPaneMin} className={props(styles.pane).className}>
      <main aria-busy={sessionId !== undefined && !ready} {...props(styles.main)}>
        <header {...props(page.column, styles.header)}>
          <div {...props(styles.mobileOnly)}>
            <Sheet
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
              {list(sheetQuery, sheetRename)}
            </Sheet>
          </div>
          {collapsed ? (
            <div {...props(styles.desktopOnly)}>
              <IconButton label={t('nav.expandSidebar')} name="panel-left" onClick={() => setCollapsed(false)} />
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
            {visibleExportFeedback ? (
              <span
                role="status"
                aria-live="polite"
                data-testid="export-feedback"
                {...props(styles.exportFeedback, visibleExportFeedback.tone === 'error' && styles.exportFeedbackError)}
              >
                <Icon name={visibleExportFeedback.tone === 'error' ? 'x' : 'check'} tone={visibleExportFeedback.tone === 'error' ? 'danger' : 'muted'} />
                {visibleExportFeedback.text}
              </span>
            ) : null}
            {ready && hasMessages ? (
              <IconButton
                ref={transcriptSearchTriggerRef}
                data-testid="transcript-search-trigger"
                name="search"
                label={searchOpen ? t('search.close') : t('search.open')}
                aria-expanded={searchOpen}
                active={searchOpen}
                onClick={() => (searchOpen ? closeTranscriptSearch() : openTranscriptSearch())}
              />
            ) : null}
            {ready ? (
              <IconButton
                name="panel-right"
                label={preview ? t('nav.closeFiles') : t('nav.openFiles')}
                aria-expanded={preview !== null}
                active={preview !== null}
                onClick={() => (preview ? closePreview() : openPreview(null))}
              />
            ) : null}
            {ready ? <Menu
              align="end"
              triggerTestId="session-actions"
              trigger={<IconButton label={t('nav.sessionActions')} name="more-horizontal" />}
              items={[
                { label: shareAction, icon: 'share' as const },
                { label: downloadMarkdownAction, icon: 'download' as const },
                { label: copyMarkdownAction, icon: 'copy' as const },
                { separator: true },
                { label: renameAction, icon: 'pencil' as const },
                { label: archiveAction, icon: archived ? 'archive-restore' as const : 'archive' as const },
                { label: deleteAction, tone: 'danger' as const, icon: 'trash' as const },
              ]}
              onSelect={(item) => {
                if (item === shareAction) {setSharingId(activeId)}
                else if (item === downloadMarkdownAction) {downloadMarkdown()}
                else if (item === copyMarkdownAction) {copyMarkdown()}
                else if (item === renameAction) {startRename()}
                else if (item === archiveAction) {setSessionArchived(activeId, !archived)}
                else if (item === deleteAction) {askDelete()}
              }}
            /> : null}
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
            query={transcriptQuery}
            activeIndex={activeSearchIndex}
            total={searchMatches.length}
            inputRef={transcriptSearchInputRef}
            onQueryChange={updateTranscriptQuery}
            onPrevious={() => stepTranscriptSearch(-1)}
            onNext={() => stepTranscriptSearch(1)}
            onClose={closeTranscriptSearch}
          />
        ) : null}

        <div {...props(styles.viewport)}>
          <LoadingStatus loading={transcriptLoading} label={t('transcript.loading')} />
          <div ref={scrollRef} onScroll={onScroll} data-testid="transcript-scroll" aria-busy={transcriptLoading} {...props(styles.scroll, firstPrompt && styles.emptyScroll)}>
            {transcriptLoading && pending.length === 0 ? <div {...props(page.column, styles.messages)}><LoadingSkeleton kind="transcript" /></div> : null}
            {hasMessages ? (
              <div ref={observeContent} {...props(page.column, styles.messages)}>
                <TranscriptSearchContext value={transcriptSearchContext}>
                  <PreviewContext value={previewContext}><MessageList view={transcript ?? emptyTranscript} sessionId={sessionId} base={base} earlier={earlier === 'failed' ? () => setEarlier('idle') : undefined} pending={pending} awaiting={awaitingResponse} retry={(item) => void submit(item)} /></PreviewContext>
                </TranscriptSearchContext>
              </div>
            ) : null}
          </div>
          {!firstPrompt && hasMessages ? <ScrollRail container={scrollRef} /> : null}
          {!firstPrompt && hasMessages && showJump ? (
            <div {...props(styles.jumpWrap)}>
              <Button
                variant="line"
                aria-label={running ? t('transcript.jumpToLatestLive') : t('transcript.jumpToLatest')}
                title={running ? t('transcript.jumpToLatestLive') : t('transcript.jumpToLatest')}
                data-testid="jump-to-latest"
                data-streaming={running ? 'true' : 'false'}
                style={[styles.jumpButton, running && styles.jumpButtonLive]}
                onClick={toBottom}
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
            {firstPrompt ? (
              <div {...props(styles.projectBar)}>
                {orderedProjects.length > 0 ? <Menu
                  triggerTestId="project-picker"
                  trigger={
                    <Button variant="quiet" style={styles.projectPicker}>
                      <Icon name="folder" tone="inherit" />
                      <span>{activeProject?.name ?? currentProject}</span>
                      <Icon name="chevron-down" />
                    </Button>
                  }
                  items={[
                    ...orderedProjects.map((project) => project.name),
                    ...(orderedProjects.length > 0 ? [{ separator: true as const }] : []),
                    { label: newProjectAction, icon: 'plus' as const },
                  ]}
                  onSelect={(item) => {
                    if (item === newProjectAction) {return openNewProject()}
                    const target = orderedProjects.find((project) => project.name === item)
                    if (target && target.id !== currentProject) {void switchProject(target.id)}
                  }}
                /> : null}
              </div>
            ) : null}
            <AskStack asks={asks} onAnswer={answer} />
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
            {startError ? <div role="alert" {...props(styles.status)}>{startError}<Button onClick={() => send()}>{t('common.retry')}</Button></div> : null}
            <Composer
              sessionId={sessionId}
              sendDisabled={starting || (sessionId !== undefined && !loaded) || pending.some((item) => !item.error)}
              disabled={starting || (sessionId !== undefined && !loaded)}
              focusRequest={focusRequest}
              attachments={attachments}
              error={composerError}
              stats={stats}
              speed={speed}
              onAttach={(files) => {
                setComposerError(undefined)
                setAttachments((current) => [...current, ...files])
              }}
              onRemoveAttachment={(index) => {
                setComposerError(undefined)
                setAttachments((current) => current.filter((_, at) => at !== index))
              }}
              value={sessionId === undefined || loaded ? draft : ''}
              onChange={setDraft}
              onSend={(behavior) => void send(behavior)}
              onStop={stop}
              running={running || Boolean(view?.bash)}
              model={view?.state.model ?? startModel}
              thinkingLevel={view?.state.thinkingLevel ?? startThinking}
              thinkingLevels={view?.state.thinkingLevels ?? startModel?.thinkingLevels}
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
        </footer>
      </main>
      </Pane>
      {preview && ready && sessionId && stacked === false && <>
        <PaneDivider label={t('nav.resizeFiles')} />
        <Pane id="files-pane" defaultSize={32} minSize={size.filesPaneMin} className={props(styles.pane).className}>
          <FilePanel key={sessionId} mobile={false} session={sessionId} target={preview.target} open={(target) => setPreview({ target })} back={() => setPreview({ target: null })} close={closePreview} />
        </Pane>
      </>}
      </PaneGroup>

      {sharingId === activeId && sharingId ? <ShareSessionDialog id={sharingId} shared={!!(activeSession ?? snapshot?.session)?.shared} close={() => setSharingId(undefined)} /> : null}
      {preview && ready && sessionId && stacked ? (
        <Dialog fullScreen open title={t('nav.files')} closeLabel={t('nav.closeFiles')} onOpenChange={(open) => { if (!open) {closePreview()} }}>
          <FilePanel mobile session={sessionId} target={preview.target} open={(target) => setPreview({ target })} back={() => setPreview({ target: null })} close={closePreview} />
        </Dialog>
      ) : null}

      {deleteTarget ? <DeleteProjectDialog project={deleteTarget} close={() => {
        setDeleteTarget(null)
        if (stacked) {setSheetOpen(true)}
      }} removed={() => {
        setProjects((current) => current.filter((item) => item.id !== deleteTarget.id))
        forget('projects')
        setDeleteTarget(null)
        if (activeScope === deleteTarget.id) {
          scopePreference = allProjects
          setScope(allProjects)
        }
        if (currentProject === deleteTarget.id) {
          creation.current++
          setCreated(undefined)
          setStartError(undefined)
          setSheetOpen(false)
          void navigate({ to: '/', search: {}, replace: true })
        }
      }} /> : null}
      <Dialog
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
            <Button type="button" data-testid="new-project-cancel" onClick={() => setNewProjectOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" variant="fill" data-testid="new-project-submit" disabled={creatingProject}>
              {t('common.create')}
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  )
}
