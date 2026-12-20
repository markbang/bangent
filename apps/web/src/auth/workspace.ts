import { isSessionPage } from '@bangent/sdk'
import { hasLogin, lockWorkspace, loginChanged, loginEnded, loginRequired, retireWorkspace, sameDocumentLogin, unlockWorkspace } from '../api-fetch'
import { identify, setupRequired } from './auth-client'
import type { Viewer } from './auth-client'

let workspaceTitle = 'bangent'

export function setWorkspaceTitle(title: string) {
  workspaceTitle = title
  if (!document.body.inert && sameDocumentLogin()) {document.title = title}
}

/** Protect the whole document, including portals. Keep the mounted editor only while this login can still be confirmed. */
export function protectWorkspace(show: (viewer: Viewer | undefined) => void, reconnecting: string) {
  const events = new AbortController()
  const options = { signal: events.signal }
  let viewer: Viewer | undefined
  let check: AbortController | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  let focus: HTMLElement | undefined
  let away = false
  let ended = false

  const lock = () => {
    clearTimeout(retry)
    check?.abort()
    lockWorkspace()
    if (!document.body.inert) {
      workspaceTitle = document.title
      focus = document.querySelector<HTMLElement>(':focus') ?? undefined
    }
    document.body.inert = true
    document.title = 'bangent'
  }
  const end = () => {
    lock()
    ended = true
    show(undefined)
  }
  const replace = () => {
    if (ended) {return}
    retireWorkspace()
    window.location.reload()
  }
  const reveal = (next: Viewer) => {
    if (next.kind === 'owner') {unlockWorkspace()}
    viewer = next
    document.body.inert = false
    document.title = workspaceTitle
    show(next)
    if (focus?.isConnected && document.activeElement === document.body) {focus.focus({ preventScroll: true })}
    focus = undefined
  }
  const verify = async () => {
    if (ended || !sameDocumentLogin() || viewer?.kind === 'guest') {return}
    lock()
    if (away || document.visibilityState === 'hidden' || !navigator.onLine) {return}
    const request = new AbortController()
    check = request
    const current = () => !request.signal.aborted && sameDocumentLogin() && !document.hidden && navigator.onLine
    const shared = isSessionPage(window.location.pathname)
    const deadline = setTimeout(() => {if (current()) {void verify()}}, 10_000)
    try {
      if (import.meta.env.DEV && !viewer && !shared && await setupRequired()) {
        if (current()) {window.location.replace('/setup')}
        return
      }
      const next = hasLogin ? await identify(request.signal) : { kind: 'guest' as const }
      if (!current()) {return}
      if (next.kind === 'guest' && !shared) {
        retireWorkspace()
        const path = window.location.pathname + window.location.search
        window.location.replace(`/login?next=${encodeURIComponent(path)}`)
        return
      }
      if (viewer?.kind === 'owner' && (next.kind !== 'owner' || viewer.readingScope !== next.readingScope)) {return replace()}
      reveal(next)
    } catch {
      if (!current()) {return}
      document.title = `${reconnecting} · bangent`
      retry = setTimeout(() => void verify(), 3000)
    } finally {clearTimeout(deadline)}
  }
  const suspend = () => {if (viewer?.kind !== 'guest') {lock()}}
  const resume = () => {void verify()}
  window.addEventListener(loginEnded, end, options)
  window.addEventListener(loginChanged, replace, options)
  window.addEventListener(loginRequired, resume, options)
  window.addEventListener('pagehide', () => {away = true; suspend()}, options)
  window.addEventListener('pageshow', (event) => {
    if (away || event.persisted) {away = false; resume()}
  }, options)
  window.addEventListener('blur', suspend, options)
  window.addEventListener('focus', resume, options)
  window.addEventListener('offline', suspend, options)
  window.addEventListener('online', resume, options)
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' ? suspend() : resume(), options)
  window.cookieStore?.addEventListener('change', sameDocumentLogin, options)
  const guard = (event: Event) => {
    if (!ended && sameDocumentLogin() && !document.body.inert) {return}
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  for (const name of ['pointerdown', 'click', 'keydown', 'beforeinput', 'submit', 'paste', 'drop']) {
    window.addEventListener(name, guard, { ...options, capture: true })
  }
  resume()
  return () => {
    events.abort()
    check?.abort()
    clearTimeout(retry)
    lockWorkspace()
    document.body.inert = false
  }
}
