import { useRouter } from '@tanstack/react-router'
import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { currentLogin } from '../api-fetch'

type Original = { id: number; project: string; text: string }
type Waiting = { original: Original; cancel: () => void }
type Draft = { session: string; project: string; text: string; references: ReadonlyArray<string>; attachments: ReadonlyArray<File> }
type Store = {
  parked: Draft | undefined
  parkDraft: (draft: Draft | undefined) => void
  rows: ReadonlyArray<Original>
  begin: (project: string, text: string, cancel: () => void) => () => boolean
  leave: () => void
  discard: (id: number) => void
  removeProject: (project: string) => { stillCreating: boolean }
}

const Context = createContext<Store | undefined>(undefined)

/** Only the new-chat editor can be waiting. A navigation frees that editor synchronously, not when creation answers. */
export function UnsentProvider({ children }: { children: ReactNode }) {
  const router = useRouter()
  const [rows, setRows] = useState<ReadonlyArray<Original>>([])
  const waiting = useRef<Waiting | undefined>(undefined)
  const [parked, setParked] = useState<Draft>()
  const sequence = useRef(0)
  const login = useRef<(() => boolean) | undefined>(undefined)

  const clear = useCallback(() => {
    waiting.current?.cancel()
    waiting.current = undefined
    login.current = undefined
    setParked(undefined)
    setRows([])
  }, [])
  const checkLogin = useCallback(() => {
    if (login.current && !login.current()) {clear()}
  }, [clear])
  const leave = useCallback(() => {
    checkLogin()
    const entry = waiting.current
    if (!entry) {return}
    waiting.current = undefined
    entry.cancel()
    setRows((list) => [...list, entry.original])
  }, [checkLogin])

  useLayoutEffect(() => {
    const unsubscribe = router.subscribe('onBeforeNavigate', ({ toLocation }) => {
      if (toLocation.pathname !== '/') {leave()}
      else {checkLogin()}
    })
    // Back can traverse two new-chat entries with the same pathname. Changing the rail filter only replaces the current entry.
    const onHide = (event: PageTransitionEvent) => {if (!event.persisted) {clear()}}
    window.addEventListener('popstate', leave)
    window.addEventListener('pagehide', onHide)
    window.addEventListener('focus', checkLogin)
    document.addEventListener('visibilitychange', checkLogin)
    window.cookieStore?.addEventListener('change', checkLogin)
    return () => {
      unsubscribe()
      window.removeEventListener('popstate', leave)
      window.removeEventListener('pagehide', onHide)
      window.removeEventListener('focus', checkLogin)
      document.removeEventListener('visibilitychange', checkLogin)
      window.cookieStore?.removeEventListener('change', checkLogin)
    }
  }, [router, clear, checkLogin, leave])

  const begin = (project: string, text: string, cancel: () => void) => {
    checkLogin()
    const sameLogin = login.current ??= currentLogin()
    const id = ++sequence.current
    waiting.current = { original: { id, project, text }, cancel }
    return () => {
      checkLogin()
      if (waiting.current?.original.id === id) {waiting.current = undefined}
      return sameLogin()
    }
  }
  const discard = (id: number) => setRows((list) => list.filter((row) => row.id !== id))
  const parkDraft = useCallback((draft: Draft | undefined) => {
    checkLogin()
    if (draft) {login.current ??= currentLogin()}
    setParked(draft)
  }, [checkLogin])
  const removeProject = (project: string) => {
    if (parked?.project === project) {setParked(undefined)}
    if (waiting.current?.original.project === project) {
      waiting.current.cancel()
      waiting.current = undefined
    }
    setRows((list) => list.filter((row) => row.project !== project))
    return { stillCreating: waiting.current !== undefined }
  }
  return <Context.Provider value={{ rows, begin, leave, discard, removeProject, parked, parkDraft }}>{children}</Context.Provider>
}

export function useUnsent(project: string) {
  const store = useContext(Context)
  if (!store) {throw new Error('Unsent messages are used outside UnsentProvider')}
  const rows = store.rows.filter((row) => row.project === project)
  return { ...store, rows, full: rows.length >= 5 }
}
