import { ApiError } from '@bangent/sdk'
import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Dispatch, ReactNode, RefObject, SetStateAction } from 'react'
import { api } from '../api'
import { translator } from '../i18n/translate'
import type { Translate } from '../i18n/translate'
import { uploadAttachment } from './attachments-client'
import { shellCommand } from './composer-model'

export type Submission = { id: string; session: string; text: string; files: ReadonlyArray<File>; behavior?: 'followUp'; error?: string }

type Feed = { session: string | undefined; refresh: (() => void) | undefined; t: Translate }

type Store = {
  items: ReadonlyArray<Submission>
  setItems: Dispatch<SetStateAction<Array<Submission>>>
  busy: RefObject<Set<string>>
  feedRef: RefObject<Feed>
}

const Context = createContext<Store | undefined>(undefined)

/** A submission in flight belongs to the run, not to the page that started it: it must survive the jump from the new-session page to the session. */
export function SubmissionsProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Array<Submission>>([])
  const busy = useRef(new Set<string>())
  const feedRef = useRef<Feed>({ session: undefined, refresh: undefined, t: translator('en') })
  const store = useMemo(() => ({ items, setItems, busy, feedRef }), [items])
  return <Context.Provider value={store}>{children}</Context.Provider>
}

function useStore(): Store {
  const store = useContext(Context)
  if (store === undefined) {throw new Error('Submissions are used outside SubmissionsProvider')}
  return store
}

export function useSubmissions(session: string | undefined, receipts: ReadonlyArray<string> | undefined, refresh: (() => void) | undefined, t: Translate = translator('en')) {
  const store = useStore()
  const { items, setItems, busy, feedRef } = store
  useLayoutEffect(() => { feedRef.current = { session, refresh, t } }, [feedRef, session, refresh, t])
  const [previousReceipts, setPreviousReceipts] = useState(receipts)
  if (previousReceipts !== receipts) {
    setPreviousReceipts(receipts)
    if (receipts?.length && items.some((row) => receipts.includes(row.id))) {
      setItems((rows) => rows.filter((row) => !receipts.includes(row.id)))
    }
  }

  /** Sends one submission; resolves with the error that kept it from going out, or `undefined` once it went out. */
  const submit = useCallback(async (item: Submission) => {
    const { id, text, files, behavior } = item
    if (busy.current.has(id)) {return}
    busy.current.add(id)
    setItems((rows) => [...rows.filter((row) => row.id !== id), { ...item, error: undefined }])
    const { refresh: reload } = feedRef.current
    const refreshPage = () => { if (feedRef.current.session === item.session) {reload?.()} }
    let failure: unknown
    try {
      const shell = files.length ? undefined : shellCommand(text)
      if (shell) {await api.sessions.bash(item.session, shell.command, shell.excludeFromContext)}
      else {
        const attachments = await Promise.all(files.map(async (file) => (await uploadAttachment(item.session, file, feedRef.current.t)).id))
        await api.sessions.prompt(item.session, { requestId: id, text, attachments, behavior })
      }
      // The live receipt hands the bubble over to Pi even when the HTTP response and SSE arrive out of order.
      if (shell) {setItems((rows) => rows.filter((row) => row.id !== id))}
      refreshPage()
    } catch (error) {
      failure = error
      if (error instanceof ApiError && error.code === 'trust-required') {refreshPage()}
      setItems((rows) => rows.map((row) => row.id === id ? { ...row, error: error instanceof Error ? error.message : String(error) } : row))
    } finally {
      busy.current.delete(id)
    }
    return failure
  }, [busy, feedRef, setItems])

  return { pending: items.filter((row) => row.session === session && !receipts?.includes(row.id)), submit }
}
