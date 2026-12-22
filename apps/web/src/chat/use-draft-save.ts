import { useEffect, useLayoutEffect, useMemo } from 'react'
import { api } from '../api'
import { currentLogin, hasLogin, loginEnded, sameDocumentLogin } from '../api-fetch'
import { warn } from '../warn'

type Draft = {
  current: () => boolean
  restore: (remote: string) => string
  edit: (text: string, remote: string | undefined) => void
  flush: (keepalive?: boolean) => Promise<void>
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
  let writing: AbortController | undefined
  const draft: Draft = {
    current,
    restore: (remote) => current() ? latest ?? remote : remote,
    edit(text, remote) {
      if (latest === undefined) {confirmed = remote}
      latest = text
    },
    discard() {
      latest = undefined
      writing?.abort()
      if (pending.get(id) === draft) {pending.delete(id)}
    },
    async flush(keepalive = false) {
      // Render-time restore only reads the binding. A queued save must also retire a changed login.
      if (latest === undefined || scope !== pending || !hasLogin || !sameDocumentLogin()) {return}
      if (writing) {
        // Only pagehide cannot wait for the queue. Replace even a write that the user has since undone.
        if (!keepalive) {return}
        writing.abort()
      } else if (latest === confirmed) {return}
      const text = latest
      const request = new AbortController()
      writing = request
      pending.set(id, draft)
      try {
        await api.sessions.saveDraft(id, text, { keepalive, signal: request.signal })
        if (request.signal.aborted) {return}
        confirmed = text
      } catch (error) {
        if (request.signal.aborted) {return}
        confirmed = undefined
        warn('Saving the draft failed', error)
      }
      writing = undefined
      if (pending.get(id) !== draft) {return}
      if (latest !== text) {void draft.flush()}
      else if (confirmed === text) {pending.delete(id)}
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
    discard: () => draft?.discard(),
  }
}
