import { useEffect, useLayoutEffect, useMemo } from 'react'
import { api } from '../api'
import { currentLogin, fingerprint, hasLogin, loginEnded, sameDocumentLogin } from '../api-fetch'
import { warn } from '../warn'

type Draft = {
  current: () => boolean
  restore: (remote: string) => string
  edit: (text: string, remote: string | undefined) => void
  flush: (keepalive?: boolean) => Promise<void>
  take: () => Promise<string | undefined>
  clearRestored: (base: string) => Promise<boolean>
  discard: () => void
}

// Only unfinished writes outlive a visit. A later, independent visit reads the server again.
let pending = new Map<string, Draft>()
if (typeof window !== 'undefined') {window.addEventListener(loginEnded, () => {pending = new Map()})}

function openDraft(id: string): Draft {
  const previous = pending.get(id)
  if (previous?.current()) {return previous}
  const login = currentLogin()
  const scope = pending
  const current = () => scope === pending && login()
  let latest: string | undefined
  let confirmed: string | undefined
  let restored = false
  let writing: { text: string; controller: AbortController; done: Promise<unknown>; taken?: boolean } | undefined
  const draft: Draft = {
    current,
    restore: (remote) => current() ? latest ?? remote : remote,
    edit(text, remote) {
      if (latest === undefined) {
        confirmed = remote
        restored = text === remote
      } else if (latest !== text) {restored = false}
      latest = text
    },
    async take() {
      // Freeze this submission's base before later edits or snapshots can change it. Never queue an empty PUT.
      const request = writing
      let base = confirmed
      restored = false
      latest = confirmed = ''
      if (request) {
        request.taken = true
        const saved = await request.done.then(() => !request.controller.signal.aborted, () => false)
        if (saved) {base = request.text}
      }
      return base === undefined ? undefined : fingerprint(base).catch(() => undefined)
    },
    async clearRestored(base) {
      if (!restored || !latest || await fingerprint(latest).catch(() => undefined) !== base) {return false}
      if (!restored || !current()) {return false}
      restored = false
      latest = confirmed = ''
      return true
    },
    discard() {
      restored = false
      latest = undefined
      writing?.controller.abort()
      if (pending.get(id) === draft) {pending.delete(id)}
    },
    async flush(keepalive = false) {
      // Render-time restore only reads the binding. A queued save must also retire a changed login.
      if (latest === undefined || scope !== pending || !hasLogin || !sameDocumentLogin()) {return}
      if (writing) {
        // Only pagehide cannot wait for the queue. Replace even a write that the user has since undone.
        if (!keepalive || (writing.taken && latest === confirmed)) {return}
        writing.controller.abort()
      } else if (latest === confirmed) {return}
      const text = latest
      const controller = new AbortController()
      const request = { text, controller, done: api.sessions.saveDraft(id, text, { keepalive, signal: controller.signal }), taken: false }
      writing = request
      pending.set(id, draft)
      try {
        await request.done
        if (controller.signal.aborted) {return}
        if (!request.taken) {confirmed = text}
      } catch (error) {
        if (controller.signal.aborted) {return}
        if (!request.taken) {confirmed = undefined}
        warn('Saving the draft failed', error)
      }
      writing = undefined
      if (pending.get(id) !== draft) {return}
      if (latest === confirmed) {pending.delete(id)}
      else if (latest !== text || request.taken) {void draft.flush()}
    },
  }
  return draft
}

export function useDraftSave(sessionId: string | undefined, text: string, loaded: boolean, serverDraft: string | undefined) {
  // Capture the overlapping write before the snapshot starts, even if the PUT finishes before the GET.
  const draft = useMemo(() => sessionId === undefined ? undefined : openDraft(sessionId), [sessionId])
  useLayoutEffect(() => {
    if (loaded) {draft?.edit(text, serverDraft)}
  }, [draft, text, loaded, serverDraft])
  useEffect(() => {
    if (!loaded || !draft) {return}
    const timer = setTimeout(() => void draft.flush(), 400)
    return () => clearTimeout(timer)
  }, [draft, text, loaded])
  useLayoutEffect(() => {
    if (!loaded || !draft) {return}
    const onHide = () => void draft.flush(true)
    window.addEventListener('pagehide', onHide)
    return () => {
      window.removeEventListener('pagehide', onHide)
      void draft.flush()
    }
  }, [draft, loaded])
  return {
    restore: (remote: string) => draft?.restore(remote) ?? remote,
    flush: () => {if (loaded) {void draft?.flush()}},
    take: () => draft?.take(),
    clearRestored: (base: string) => draft?.clearRestored(base),
    discard: () => draft?.discard(),
  }
}
