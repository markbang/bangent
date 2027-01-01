import { deliver, messageCount } from '@bangent/sdk'
import type { AnswerEdit, MemoryPage, PromptAnswer, SessionSummary } from '@bangent/sdk'
import { useRouter } from '@tanstack/react-router'
import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import { api } from '../api'
import { actionSignal, loginEnded } from '../api-fetch'
import { watchWorkspaceVisits } from '../auth/workspace'
import { createFirstMemory, promptAttempt } from './first-memory'
import { translator } from '../i18n/translate'
import type { Translate } from '../i18n/translate'
import { uploadAttachment } from './attachments-client'
import { shellCommand } from './composer-model'
import type { SessionLoad } from './use-session'

type Submission = {
  id: string; session: string; text: string; files: ReadonlyArray<File>; behavior?: 'followUp'
  edit?: { answerEdit: AnswerEdit; preview: string; draftBase?: Promise<string | undefined> }
}
export type PendingSubmission = Submission & { attachmentIds?: Array<string>; after?: number } & (
  { status: 'sending' | 'accepted' | 'unconfirmed' } | { status: 'failed'; error: string }
)

type ReceiptCheck = (session: string, id: string) => boolean

type Feed = { session: string | undefined; refresh: (() => void) | undefined; hasReceipt: ReceiptCheck; t: Translate }

type FirstPrompt = { id: string; request: string; session: SessionSummary | null }

type Store = {
  memory: ReturnType<typeof createFirstMemory>
  unconfirmed: ReadonlyArray<{ session: SessionSummary; text: string }>
  start: (session: SessionSummary, request: string) => void
  sessionChanged: (id: string, session: SessionSummary | null) => void
  items: ReadonlyArray<PendingSubmission>
  current: RefObject<ReadonlyArray<PendingSubmission>>
  update: (change: (rows: ReadonlyArray<PendingSubmission>) => ReadonlyArray<PendingSubmission>) => void
  feedRef: RefObject<Feed>
}

const Context = createContext<Store | undefined>(undefined)

/** A submission in flight belongs to the run, not to the page that started it: it must survive the jump from the new-session page to the session. */
export function SubmissionsProvider({ children }: { children: ReactNode }) {
  const [memory] = useState(createFirstMemory)
  const router = useRouter()
  useLayoutEffect(() => {
    const unsubscribe = watchWorkspaceVisits(router, path => memory.navigate(path))
    const events = new AbortController()
    const options = { signal: events.signal }
    for (const name of ['popstate', loginEnded]) {window.addEventListener(name, memory.leave, options)}
    window.addEventListener('pagehide', event => event.persisted ? memory.pause() : memory.leave(), options)
    window.addEventListener('blur', () => memory.pause(), options)
    window.addEventListener('offline', memory.interrupted, options)
    document.addEventListener('visibilitychange', () => document.hidden ? memory.pause() : memory.checkLogin(), options)
    window.addEventListener('focus', memory.checkLogin, options)
    window.cookieStore?.addEventListener('change', memory.checkLogin, options)
    return () => {
      unsubscribe()
      events.abort()
      memory.leave()
    }
  }, [router, memory])
  const [items, setItems] = useState<ReadonlyArray<PendingSubmission>>([])
  const [firsts, setFirsts] = useState<ReadonlyArray<FirstPrompt>>([])
  const start = useCallback((session: SessionSummary, request: string) => {
    setFirsts((rows) => [{ id: session.id, request, session }, ...rows])
  }, [])
  const sessionChanged = useCallback((id: string, session: SessionSummary | null) => {
    memory.changed(id, session)
    setFirsts((rows) => rows.some((row) => row.id === id) ? rows.map((row) => row.id === id ? { ...row, session } : row) : rows)
  }, [memory])
  const current = useRef<ReadonlyArray<PendingSubmission>>([])
  const feedRef = useRef<Feed>({ session: undefined, refresh: undefined, hasReceipt: () => false, t: translator('en') })
  const update = useCallback<Store['update']>((change) => {
    const next = change(current.current)
    if (next !== current.current) {
      current.current = next
      setItems(next)
      setFirsts((rows) => rows.length ? rows.filter(({ id, request }) => next.some((row) => row.session === id && row.id === request)) : rows)
    }
  }, [])
  const store = useMemo<Store>(() => {
    const unconfirmed = firsts.flatMap(({ id, request, session }) => {
      const item = items.find((row) => row.session === id && row.id === request)
      return session && item?.status === 'unconfirmed' ? [{ session, text: item.text }] : []
    })
    return { memory, items, current, update, feedRef, unconfirmed, start, sessionChanged }
  }, [memory, items, update, firsts, start, sessionChanged])
  return <Context.Provider value={store}>{children}</Context.Provider>
}

function useStore(): Store {
  const store = useContext(Context)
  if (store === undefined) {throw new Error('Submissions are used outside SubmissionsProvider')}
  return store
}

export const useFirstMemory = () => useStore().memory

/** Only the submission sent with the creation reply can stand in for a missing history row. */
export function useFirstPrompts() {
  const { unconfirmed, sessionChanged } = useStore()
  return { unconfirmed, sessionChanged }
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** An answer that names no disposition did not come from the agent: resend it. */
function acknowledged(answer: PromptAnswer | undefined): void {
  const disposition = answer?.disposition
  if (disposition !== 'started' && disposition !== 'queued' && disposition !== 'handled') {throw new Error('Invalid prompt acknowledgement')}
}

export function useSubmissions(session: string | undefined, load: SessionLoad, hasReceipt: ReceiptCheck, reload: () => void, t: Translate) {
  const { items, current, update, feedRef, start } = useStore()
  const ready = load.status === 'ready' && load.snapshot.session.id === session
  const view = ready ? load.view : undefined
  const refresh = ready && load.snapshot.cursor === null ? reload : undefined
  const receipts = view?.promptReceipts
  const end = ready && load.view.currentAnswer ? load.base + messageCount(load.view.messages) : undefined
  const idleEnd = !view?.running && !view?.awaitingResponse ? end : undefined
  const waiting = view?.awaitingResponse
  const refreshing = ready && load.reconnecting

  // A receipt may precede the next Pi message. Keep the bubble at the same absolute
  // transcript end, never matching by text or treating a preflight receipt as an edit commit.
  let delivering = false
  const pending: Array<PendingSubmission> = []
  const retired: Array<PendingSubmission> = []
  for (const row of items) {
    const here = row.session === session
    const receipt = here && receipts?.includes(row.id)
    const atEnd = here && row.after !== undefined && row.after === end
    if (row.status === 'accepted' || (!row.edit && receipt)) {
      if (atEnd && (row.edit ? refreshing : waiting)) {pending.push({ ...row, status: 'accepted' })}
      else {retired.push(row)}
    } else if (here) {
      if (row.status === 'sending') {
        delivering = true
        // The transcript can also win the race. Hide only the echo, not the delivery lock.
        if (row.edit && receipt && row.after !== undefined && end !== undefined && end > row.after) {continue}
      }
      pending.push(row)
    }
  }
  useLayoutEffect(() => {
    feedRef.current = { session, refresh, hasReceipt, t }
    if (retired.length) {update(rows => rows.filter(row => !retired.includes(row)))}
  })

  /**
   * Sends one submission until the agent answers. Every attempt carries the same request id, which the agent records when it
   * takes the submission (ADR 0031), so a resend never runs it twice. The row stays until the session's receipts show it.
   */
  const send = useCallback(async (item: Submission | PendingSubmission, page?: MemoryPage) => {
    const signal = actionSignal()
    if (signal.aborted) {return}
    const { id, text, files, behavior, edit } = item
    let attachmentIds = 'status' in item ? item.attachmentIds : undefined
    const after = !/^[!/]/.test(text) ? idleEnd : undefined
    const sending: PendingSubmission = { id, session: item.session, text, files, behavior, edit, attachmentIds, after, status: 'sending' }
    update((rows) => [...rows.filter((row) => row.id !== id || row.session !== item.session), sending])
    const refreshSession = edit ? reload : feedRef.current.refresh
    const refreshPage = () => { if (feedRef.current.session === item.session) {refreshSession?.()} }
    // A preflight receipt alone cannot prove a versioned change committed.
    const received = () => !edit && feedRef.current.hasReceipt(item.session, id)
    const replace = (next?: PendingSubmission) => update((rows) => {
      if (!rows.includes(sending)) {return rows}
      return next ? rows.map((row) => row === sending ? next : row) : rows.filter((row) => row !== sending)
    })
    const fail = (error: unknown, keepAttachments = true) =>
      replace({ ...sending, attachmentIds: keepAttachments ? attachmentIds : undefined, status: 'failed', error: message(error) })
    try {
      attachmentIds ??= await Promise.all(files.map(async (file) => (await uploadAttachment(item.session, file, feedRef.current.t)).id))
    } catch (error) {
      page?.update(undefined)
      fail(error)
      return
    }
    const draftBase = edit && await edit.draftBase
    if (!current.current.includes(sending)) {return}
    const shell = files.length || edit ? undefined : shellCommand(text)
    const prompt = promptAttempt(api.sessions, item.session, {
      requestId: id, text, attachments: attachmentIds, behavior, ...(edit && { answerEdit: edit.answerEdit, draftBase }),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    }, page)
    const attempt = shell
      ? async () => { await api.sessions.bash(item.session, shell.command, shell.excludeFromContext, id) }
      : async () => acknowledged(await prompt())
    const delivery = await deliver(() => {
      signal.throwIfAborted()
      return attempt()
    }, { received: () => !current.current.includes(sending) || received() })
    if (!current.current.includes(sending)) {return}
    if (delivery.status === 'delivered') {
      if (edit) {replace(after === undefined ? undefined : { ...sending, status: 'accepted' })}
      else if (after === undefined && received()) {replace()}
      refreshPage()
      return draftBase
    }
    if (delivery.status === 'undelivered' && !files.length && !shell && !text.startsWith('/')) {
      replace({ ...sending, attachmentIds, status: 'unconfirmed' })
      return
    }
    if (delivery.status === 'refused' && delivery.error.code === 'model-unavailable') {
      return fail(feedRef.current.t('provider.unavailable'))
    }
    if (edit && delivery.status === 'refused' && [400, 409].includes(delivery.error.status)) {
      refreshPage()
      return fail(feedRef.current.t('compose.answerRefused'))
    }
    if (delivery.status === 'refused' && delivery.error.code === 'trust-required') {refreshPage()}
    fail(delivery.error, !(delivery.status === 'refused' && delivery.error.code === 'attachment-not-found'))
  }, [current, feedRef, update, reload, idleEnd])

  const submit = useCallback((item: Submission, created?: SessionSummary, page?: MemoryPage) => {
    if (current.current.some((row) => row.id === item.id && row.session === item.session)) {return}
    if (created) {start(created, item.id)}
    void send(item, page)
  }, [current, send, start])

  /** Sends a failed submission again, with the same request id: if an earlier attempt was taken after all, it is answered, not run. */
  const retry = useCallback((item: PendingSubmission) => {
    const feed = feedRef.current
    if (item.status === 'sending' || item.status === 'accepted' || item.session !== feed.session || !current.current.includes(item) || (!item.edit && feed.hasReceipt(item.session, item.id))) {return}
    return send(item)
  }, [current, feedRef, send])

  const discard = () => update(rows => rows.some(row => row.session === session) ? rows.filter(row => row.session !== session) : rows)
  const recover = (item: PendingSubmission) => update(rows => rows.filter(row => row !== item))
  return { pending, sending: delivering, submit, retry, recover, discard }
}
