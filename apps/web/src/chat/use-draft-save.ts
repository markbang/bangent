import { useEffect, useEffectEvent, useLayoutEffect, useRef } from 'react';
import { api } from '../api'
import { warn } from '../warn'

/** Saves the draft a moment after it changes, and at once when the page goes away. */
export function useDraftSave(sessionId: string | undefined, draft: string, loaded: boolean, serverDraft: string | undefined) {
  const saved = useRef<{ id: string; draft: string } | undefined>(undefined)
  const latest = useRef({ sessionId, draft, loaded })
  useLayoutEffect(() => {
    latest.current = { sessionId, draft, loaded }
  }, [sessionId, draft, loaded])
  const flush = (keepalive = false) => {
    const { sessionId: id, draft: text, loaded: ready } = latest.current
    if (!ready || id === undefined || (saved.current?.id === id && saved.current.draft === text)) {return}
    saved.current = { id, draft: text }
    void api.sessions.saveDraft(id, text, { keepalive }).catch((error: unknown) => warn('Saving the draft failed', error))
  }
  const readServerDraft = useEffectEvent(() => serverDraft)
  useEffect(() => {
    if (!loaded || sessionId === undefined) {return}
    if (saved.current === undefined || saved.current.id !== sessionId) {
      saved.current = { id: sessionId, draft: readServerDraft() ?? '' }
    }
    const timer = setTimeout(() => flush(), 400)
    return () => clearTimeout(timer)
  }, [sessionId, draft, loaded])
  useEffect(() => {
    const onHide = () => flush(true)
    window.addEventListener('pagehide', onHide)
    return () => window.removeEventListener('pagehide', onHide)
  }, [])
  return { flush }
}
