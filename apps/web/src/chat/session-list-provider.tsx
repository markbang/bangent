import { createContext, useContext } from 'react'
import type { ReactNode } from 'react'
import { useSessionList } from './use-session-list'

type SessionList = ReturnType<typeof useSessionList>

const Context = createContext<SessionList | undefined>(undefined)

/** The rail's stream belongs to the chat shell, not to the transcript under it. */
export function SessionListProvider({ children }: { children: ReactNode }) {
  return <Context.Provider value={useSessionList(true)}>{children}</Context.Provider>
}

export function useLiveSessions(): SessionList {
  const list = useContext(Context)
  if (list === undefined) {throw new Error('useLiveSessions is used outside SessionListProvider')}
  return list
}
