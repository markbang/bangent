import { ApiError } from '@bangent/sdk'
import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import { api } from '../api'
import { translator } from '../i18n/translate'
import type { Translate } from '../i18n/translate'
import { uploadAttachment } from './attachments-client'
import { shellCommand } from './composer-model'

type Submission = { id: string; session: string; text: string; files: ReadonlyArray<File>; behavior?: 'followUp' }
export type PendingSubmission = Submission & { attachmentIds?: Array<string> } & (
  { status: 'sending' | 'unconfirmed' } | { status: 'failed'; error: string }
)

type ReceiptCheck = (session: string, id: string) => boolean

type Feed = { session: string | undefined; refresh: (() => void) | undefined; hasReceipt: ReceiptCheck; t: Translate }

type Store = {
  items: ReadonlyArray<PendingSubmission>
  current: RefObject<ReadonlyArray<PendingSubmission>>
  update: (change: (rows: ReadonlyArray<PendingSubmission>) => ReadonlyArray<PendingSubmission>) => void
  feedRef: RefObject<Feed>
}

const Context = createContext<Store | undefined>(undefined)

/** A submission in flight belongs to the run, not to the page that started it: it must survive the jump from the new-session page to the session. */
export function SubmissionsProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ReadonlyArray<PendingSubmission>>([])
  const current = useRef<ReadonlyArray<PendingSubmission>>([])
  const feedRef = useRef<Feed>({ session: undefined, refresh: undefined, hasReceipt: () => false, t: translator('en') })
  const update = useCallback<Store['update']>((change) => {
    const next = change(current.current)
    if (next !== current.current) {
      current.current = next
      setItems(next)
    }
  }, [])
  const store = useMemo(() => ({ items, current, update, feedRef }), [items, update])
  return <Context.Provider value={store}>{children}</Context.Provider>
}

function useStore(): Store {
  const store = useContext(Context)
  if (store === undefined) {throw new Error('Submissions are used outside SubmissionsProvider')}
  return store
}

function isDefiniteRefusal(error: unknown): error is ApiError {
  return error instanceof ApiError && error.body !== undefined && error.status >= 400 && error.status < 500 && error.status !== 408
}

export function useSubmissions(session: string | undefined, receipts: ReadonlyArray<string> | undefined, hasReceipt: ReceiptCheck, refresh: (() => void) | undefined, t: Translate = translator('en')) {
  const { items, current, update, feedRef } = useStore()
  useLayoutEffect(() => {
    feedRef.current = { session, refresh, hasReceipt, t }
    if (receipts?.length) {
      update((rows) => rows.some((row) => row.session === session && receipts.includes(row.id))
        ? rows.filter((row) => row.session !== session || !receipts.includes(row.id)) : rows)
    }
  }, [feedRef, session, refresh, hasReceipt, t, receipts, update])

  const send = useCallback(async (item: Submission | PendingSubmission) => {
    const { id, text, files, behavior } = item
    const previous = 'status' in item ? item : undefined
    let attachmentIds = previous?.attachmentIds
    const sending: PendingSubmission = { id, session: item.session, text, files, behavior, status: 'sending' }
    update((rows) => [...rows.filter((row) => row.id !== id || row.session !== item.session), sending])
    const { refresh: reload } = feedRef.current
    const refreshPage = () => { if (feedRef.current.session === item.session) {reload?.()} }
    const replace = (next?: PendingSubmission) => update((rows) => {
      if (!rows.includes(sending)) {return rows}
      return next ? rows.map((row) => row === sending ? next : row) : rows.filter((row) => row !== sending)
    })
    let dispatched = false
    try {
      const shell = files.length ? undefined : shellCommand(text)
      if (shell) {
        dispatched = true
        await api.sessions.bash(item.session, shell.command, shell.excludeFromContext)
        replace()
      } else {
        attachmentIds ??= await Promise.all(files.map(async (file) => (await uploadAttachment(item.session, file, feedRef.current.t)).id))
        if (!current.current.includes(sending) || feedRef.current.hasReceipt(item.session, id)) {replace(); return}
        dispatched = true
        const answer = await api.sessions.prompt(item.session, { requestId: id, text, attachments: attachmentIds, behavior })
        if (previous?.status === 'unconfirmed') {
          // A deduplicated resend gets an HTTP answer but does not publish another receipt.
          const disposition = answer?.disposition
          if (disposition !== 'started' && disposition !== 'queued' && disposition !== 'handled') {
            throw new Error('Invalid prompt acknowledgement')
          }
          replace()
        }
      }
      refreshPage()
    } catch (error) {
      const refused = isDefiniteRefusal(error)
      if (refused && error.code === 'trust-required') {refreshPage()}
      if (feedRef.current.hasReceipt(item.session, id)) {replace(); return}
      const retainedIds = refused && error.code === 'attachment-not-found' ? undefined : attachmentIds
      // A refusal on a resend cannot tell us what happened to the earlier attempt.
      replace(previous?.status === 'unconfirmed' || (dispatched && !refused)
        ? { ...sending, attachmentIds: retainedIds, status: 'unconfirmed' }
        : { ...sending, attachmentIds: retainedIds, status: 'failed', error: error instanceof Error ? error.message : String(error) })
    }
  }, [current, feedRef, update])

  const submit = useCallback((item: Submission) => {
    if (!current.current.some((row) => row.id === item.id && row.session === item.session)) {void send(item)}
  }, [current, send])

  const retry = useCallback((item: PendingSubmission, confirmUnconfirmed = false) => {
    const feed = feedRef.current
    // The row (and its modal) may have gone stale since the user opened it. Check even before the stream is painted.
    if (item.status === 'sending' || (item.status === 'unconfirmed' && !confirmUnconfirmed) || item.session !== feed.session
      || !current.current.includes(item) || feed.hasReceipt(item.session, item.id)) {return}
    void send(item)
  }, [current, feedRef, send])

  return { pending: items.filter((row) => row.session === session && !receipts?.includes(row.id)), submit, retry }
}
