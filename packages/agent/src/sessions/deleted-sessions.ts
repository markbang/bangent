import { rmSync } from 'node:fs'
import type { AttachmentStore } from '../attachments/attachment-store'
import type { SessionStore } from './session-store'

/** How long a deleted session can be restored: longer than any client offers its Undo (ADR 0035). */
export const restoreWindowMs = 30_000

export type DeletedSessions = {
  /** Starts the restore window of a session just marked deleted. */
  deleted: (id: string, at: number) => void
  /** The session came back: its window no longer ends in removal. */
  restored: (id: string) => void
}

/**
 * Removes each deleted session's transcript, attachments and row once its restore window closes. Windows left open by an
 * earlier server close on start, so a restart neither loses a removal nor shortens a window.
 */
export function deletedSessions({ store, attachments, windowMs = restoreWindowMs, log = (line) => process.stderr.write(`${line}\n`) }: {
  store: SessionStore
  attachments: AttachmentStore
  windowMs?: number
  log?: (line: string) => void
}): DeletedSessions {
  const timers = new Map<string, ReturnType<typeof setTimeout>>()

  const remove = (id: string) => {
    timers.delete(id)
    try {
      const session = store.deleted().find((row) => row.id === id)
      if (!session || !store.purge(id)) {return}
      if (session.piSessionFile?.endsWith('.jsonl')) {rmSync(session.piSessionFile, { force: true })}
      attachments.removeSession(id)
    } catch (error) {
      log(`Removing deleted session ${id} failed: ${Bun.inspect(error)}`)
    }
  }

  const deleted = (id: string, at: number) => {
    clearTimeout(timers.get(id))
    const timer = setTimeout(() => remove(id), Math.max(0, at + windowMs - Date.now()))
    timer.unref()
    timers.set(id, timer)
  }

  store.closed.addEventListener('abort', () => {
    for (const timer of timers.values()) {clearTimeout(timer)}
    timers.clear()
  }, { once: true })

  for (const session of store.deleted()) {deleted(session.id, session.deletedAt)}

  return {
    deleted,
    restored: (id) => {
      clearTimeout(timers.get(id))
      timers.delete(id)
    },
  }
}
