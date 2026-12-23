import { createContext, useContext, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { api } from '../api'
import { actionSignal } from '../api-fetch'
import { useFirstPrompts } from './use-submissions'

/** How long Undo is offered once a session is deleted. */
export const undoMs = 10_000
/**
 * The latest Undo can run, even with focus holding the notice open. The server keeps a deleted session restorable for 30
 * seconds (ADR 0035); this leaves the restore request time to land inside that window.
 */
export const holdMs = 20_000

export type DeletedSession = { id: string; label: string }

type Store = {
  /** The session just deleted, with when, while Undo can still bring it back. */
  deleted: (DeletedSession & { at: number }) | undefined
  /** Deletes on the server; `failed` hears why if it did not. */
  remove: (session: DeletedSession, failed: (error: unknown) => void) => void
  /** Brings the session back once its delete has landed, unless its Undo has run out. */
  restore: () => Promise<DeletedSession | undefined>
  dismiss: (id: string) => void
  /** When a chat opened by its URL turned out not to exist, so the page that opens instead says why. */
  goneAt: number | undefined
  setGone: (gone: boolean) => void
}

const Context = createContext<Store | undefined>(undefined)

/**
 * A deletion belongs to the chat shell, not to the page that made it: deleting the open session moves to another page,
 * and its Undo has to come along (ADR 0035).
 */
export function DeletedSessionProvider({ children }: { children: ReactNode }) {
  const [deleted, setDeleted] = useState<DeletedSession & { at: number }>()
  const { sessionChanged } = useFirstPrompts()
  const [goneAt, setGoneAt] = useState<number>()
  const landed = useRef<Promise<unknown>>(Promise.resolve())
  const store = useMemo<Store>(() => ({
    deleted,
    remove: (session, failed) => {
      setDeleted({ ...session, at: Date.now() })
      landed.current = api.sessions.delete(session.id).then(() => sessionChanged(session.id, null)).catch((error: unknown) => {
        setDeleted((current) => (current?.id === session.id ? undefined : current))
        failed(error)
      })
    },
    restore: async () => {
      const target = deleted
      setDeleted(undefined)
      if (!target || Date.now() > target.at + holdMs) {return undefined}
      const permission = actionSignal()
      await landed.current
      permission.throwIfAborted()
      sessionChanged(target.id, await api.sessions.restore(target.id))
      return permission.aborted ? undefined : { id: target.id, label: target.label }
    },
    dismiss: (id) => setDeleted((current) => (current?.id === id ? undefined : current)),
    goneAt,
    setGone: (gone) => setGoneAt(gone ? Date.now() : undefined),
  }), [deleted, goneAt, sessionChanged])
  return <Context.Provider value={store}>{children}</Context.Provider>
}

export function useDeletedSession(): Store {
  const store = useContext(Context)
  if (!store) {throw new Error('useDeletedSession needs a DeletedSessionProvider in the chat shell.')}
  return store
}
