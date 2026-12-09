import { createContext, useContext, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { api } from '../api'

export type DeletedSession = { id: string; label: string }

type Store = {
  /** The session just deleted, while Undo can still bring it back. */
  deleted: DeletedSession | undefined
  /** Deletes on the server; `failed` hears why if it did not. */
  remove: (session: DeletedSession, failed: (error: unknown) => void) => void
  /** Brings the session back once its delete has landed. */
  restore: () => Promise<DeletedSession | undefined>
  dismiss: (id: string) => void
  /** A chat that was opened by its URL but no longer exists, so the page that opens instead says why. */
  gone: boolean
  setGone: (gone: boolean) => void
}

const Context = createContext<Store | undefined>(undefined)

/**
 * A deletion belongs to the chat shell, not to the page that made it: deleting the open session moves to another page,
 * and its Undo has to come along (ADR 0035).
 */
export function DeletedSessionProvider({ children }: { children: ReactNode }) {
  const [deleted, setDeleted] = useState<DeletedSession>()
  const [gone, setGone] = useState(false)
  const landed = useRef<Promise<unknown>>(Promise.resolve())
  const store = useMemo<Store>(() => ({
    deleted,
    remove: (session, failed) => {
      setDeleted(session)
      landed.current = api.sessions.delete(session.id).catch((error: unknown) => {
        setDeleted((current) => (current?.id === session.id ? undefined : current))
        failed(error)
      })
    },
    restore: async () => {
      const target = deleted
      if (!target) {return undefined}
      setDeleted(undefined)
      await landed.current
      await api.sessions.restore(target.id)
      return target
    },
    dismiss: (id) => setDeleted((current) => (current?.id === id ? undefined : current)),
    gone,
    setGone,
  }), [deleted, gone])
  return <Context.Provider value={store}>{children}</Context.Provider>
}

export function useDeletedSession(): Store {
  const store = useContext(Context)
  if (!store) {throw new Error('useDeletedSession needs a DeletedSessionProvider in the chat shell.')}
  return store
}
