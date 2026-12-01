import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { useSessionList } from './use-session-list'

type SessionList = ReturnType<typeof useSessionList>

const Context = createContext<{ list: SessionList; open: () => void } | undefined>(undefined)

/**
 * The rail's stream belongs to the chat shell, not to the transcript under it. Only a page that shows the rail asks for
 * it; a guest reading a shared session never opens an owner-only stream.
 */
export function SessionListProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const ask = useCallback(() => setOpen(true), [])
  const list = useSessionList(open)
  return <Context.Provider value={{ list, open: ask }}>{children}</Context.Provider>
}

export function useLiveSessions(): SessionList {
  const store = useContext(Context)
  if (store === undefined) {throw new Error('useLiveSessions is used outside SessionListProvider')}
  const { open } = store
  useEffect(() => {
    open()
  }, [open])
  return store.list
}
