import { isSessionPage } from '@bangent/sdk'
import type { RegisteredRouter, RouterHistory } from '@tanstack/react-router'
import { conflict, hasLogin, lockWorkspace, loginChanged, loginCheckForEntry, loginEnded, loginRequired, retireWorkspace, sameDocumentLogin, unlockWorkspace } from '../api-fetch'
import { clearReadingPositions } from '../chat/reading-position'
import { checkHandoff, identify, setupRequired } from './auth-client'
import type { Viewer } from './auth-client'
import { reachedLogin, restoreSignOut, watchSignOut } from './sign-out'

let workspaceTitle = 'bangent'
const markingVisit = new WeakMap<RouterHistory, string>()

/** Only the synchronous notification from stamping this entry is not a new visit. */
export function watchWorkspaceVisits(router: Pick<RegisteredRouter, 'history' | 'subscribe'>, navigate: (path: string) => void) {
  return router.subscribe('onBeforeNavigate', ({ toLocation }) => {
    const key = toLocation.state.__TSR_key
    if (!key || markingVisit.get(router.history) !== key) {navigate(toLocation.pathname)}
  })
}

function canFocus(element: Element): element is Element & Pick<HTMLElement, 'focus'> {
  return 'focus' in element && typeof element.focus === 'function'
}

export function setWorkspaceTitle(title: string) {
  workspaceTitle = title
  if (!document.body.inert && sameDocumentLogin()) {document.title = title}
}

/** Protect the whole document, including portals. Keep the mounted editor only while this login can still be confirmed. */
export function protectWorkspace(history: RouterHistory, show: (viewer: Viewer | undefined) => void, reconnecting: string, recovery?: HTMLDialogElement | null) {
  const events = new AbortController()
  const options = { signal: events.signal }
  let viewer: Viewer | undefined
  let check: AbortController | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  let paused = true
  let focus: Element | null = null
  let previewFrame: number | undefined
  let away = false
  let reload: NavigateEvent | undefined
  let pendingLogin = false
  let ended = false

  /** A cold traversal or reload loses the document's login. A fresh deep link has no previous visit. */
  const rememberPrivateVisit = async () => {
    const { pathname, search, state } = history.location
    if (!isSessionPage(pathname) && !(pathname === '/' && new URLSearchParams(search).has('project'))) {return}
    if (!state.__TSR_key || 'privateVisit' in state) {return}
    const privateVisit = await loginCheckForEntry(state.__TSR_key)
    if (sameDocumentLogin() && history.location.state === state) {
      // TanStack notifies subscribers synchronously here, sometimes with stale, still unmarked state.
      markingVisit.set(history, state.__TSR_key)
      try {window.history.replaceState({ ...state, privateVisit }, '')}
      finally {markingVisit.delete(history)}
    }
  }
  const stopPreview = () => {
    if (previewFrame !== undefined) {cancelAnimationFrame(previewFrame)}
    previewFrame = undefined
  }
  // A foreground check revokes actions, not the last verified picture. Cold and retired
  // documents must also conceal the entire page, including portals, synchronously.
  const lock = (keepRecovery = false) => {
    paused = true
    clearTimeout(retry)
    check?.abort()
    check = undefined
    if (!keepRecovery && recovery?.open) {recovery.close()}
    lockWorkspace()
    stopPreview()
    const keepView = viewer?.kind === 'owner' && !ended
    document.body.toggleAttribute('data-workspace-paused', keepView)
    if (keepView) {return}
    if (!document.body.inert) {workspaceTitle = document.title}
    document.body.inert = true
    document.title = 'bangent'
  }
  const end = () => {
    ended = true
    lock()
    if (viewer?.kind === 'owner' && viewer.readingScope) {clearReadingPositions(viewer.readingScope)}
    workspaceTitle = 'bangent'
    focus = null
    show(undefined)
  }
  // Retire immediately. Only the redirect belongs to the next document if a reload commits.
  const redirect = () => {
    if (!pendingLogin || away || (reload && !reload.defaultPrevented && !reload.signal.aborted)) {return}
    pendingLogin = false
    window.location.replace('/login')
  }
  const replace = () => {
    if (ended) {return}
    retireWorkspace()
    if (viewer?.kind === 'guest') {window.location.reload()}
    else {pendingLogin = true; redirect()}
  }
  const reveal = (next: Viewer) => {
    if (recovery?.open) {recovery.close()}
    if (next.kind === 'owner') {unlockWorkspace()}
    paused = false
    document.body.toggleAttribute('data-workspace-paused', false)
    if (!viewer) {
      viewer = next
      document.body.inert = false
      document.title = workspaceTitle
    }
    show(viewer)
    // Closing a modal while the body is inert can leave focus on its retry button until the next paint.
    const active = document.activeElement
    if (focus?.isConnected && (active === document.body || recovery?.contains(active)) && canFocus(focus)) {
      focus.focus({ preventScroll: true })
    }
    focus = null
    if (document.activeElement?.tagName === 'IFRAME' && previewFrame === undefined) {watchPreview()}
  }
  const interrupted = () => {
    check?.abort()
    if (!viewer) {document.title = `${reconnecting} · bangent`}
    if (recovery?.isConnected && !recovery.open) {
      focus = document.activeElement
      recovery.showModal()
    }
    if (navigator.onLine) {retry = setTimeout(() => void verify('timer'), 3000)}
  }
  const verify = async (source?: 'timer') => {
    // Even a queued timer needs an online hint. Foreground checks can reach a local server without it.
    if (ended || (source === 'timer' && !navigator.onLine)) {return}
    const shared = isSessionPage(window.location.pathname)
    const signOut = restoreSignOut(!viewer && shared && !('privateVisit' in history.location.state))
    if (signOut === 'blocked' || !sameDocumentLogin() || viewer?.kind === 'guest') {return}
    // pageshow, visibilitychange and focus can all report one return. A new absence
    // always cancels the request before another return can join it.
    if (check && !check.signal.aborted) {return}
    lock(source === 'timer')
    if (away || document.visibilityState === 'hidden') {return}
    const request = new AbortController()
    check = request
    const current = () => !request.signal.aborted && sameDocumentLogin() && !document.hidden
    const deadline = setTimeout(() => {if (current()) {interrupted()}}, 10_000)
    try {
      if (import.meta.env.DEV && !viewer && !shared && await setupRequired()) {
        if (current()) {window.location.replace('/setup')}
        return
      }
      const next = hasLogin ? await identify(request.signal) : { kind: 'guest' as const }
      if (!current()) {return}
      const { state } = history.location
      if (!viewer && 'privateVisit' in state) {
        const matches = next.kind === 'owner' && state.__TSR_key && state.privateVisit === await loginCheckForEntry(state.__TSR_key)
        if (!current()) {return}
        if (!matches) {return next.kind === 'owner' ? conflict() : replace()}
      }
      if (signOut === 'guest-only') {
        if (next.kind !== 'guest') {conflict()}
        reachedLogin()
      }
      if (viewer?.kind === 'owner' && (next.kind !== 'owner' || viewer.readingScope !== next.readingScope)) {return replace()}
      // If /login just redirected a still-cookie-bearing browser home but /me disagrees,
      // offer sign-in there instead of bouncing between /login and / indefinitely.
      if (next.kind === 'guest' && !shared && !(hasLogin && history.location.href === '/')) {
        retireWorkspace()
        const path = window.location.pathname + window.location.search
        window.location.replace(`/login?next=${encodeURIComponent(path)}`)
        return
      }
      if (!viewer && next.kind === 'owner') {
        await checkHandoff()
        if (!current()) {return}
        await rememberPrivateVisit()
        if (!current()) {return}
      }
      reveal(next)
    } catch {
      if (current()) {interrupted()}
    } finally {
      clearTimeout(deadline)
      if (check === request) {check = undefined}
    }
  }
  const suspend = () => {if (viewer?.kind !== 'guest') {lock()}}
  const resume = () => {void verify()}
  const unsubscribe = history.subscribe(() => {
    if (!markingVisit.has(history) && viewer?.kind === 'owner') {void rememberPrivateVisit()}
  })
  window.addEventListener(loginEnded, end, options)
  window.addEventListener(loginChanged, replace, options)
  window.addEventListener(loginRequired, resume, options)
  const stayed = () => {
    reload = undefined
    redirect()
  }
  window.navigation?.addEventListener('navigate', event => {
    if (event.navigationType !== 'reload' || event.destination.sameDocument || !event.signal) {return}
    reload = event
    event.signal.addEventListener('abort', redirect, { ...options, once: true })
  }, options)
  window.navigation?.addEventListener('navigateerror', stayed, options)
  window.navigation?.addEventListener('navigatesuccess', stayed, options)
  window.addEventListener('pagehide', () => {away = true; suspend()}, options)
  window.addEventListener('pageshow', (event) => {
    if (away || event.persisted) {away = false; stayed(); resume()}
  }, options)
  // A sandboxed preview takes window focus. While it owns focus, leaving the browser and
  // returning need not produce another event in this document. Never unlock from a frame.
  function watchPreview() {
    if (!document.hasFocus()) {
      if (!paused) {suspend()}
    } else if (paused) {
      resume()
      return
    } else if (document.activeElement?.tagName !== 'IFRAME') {
      stopPreview()
      return
    }
    previewFrame = requestAnimationFrame(watchPreview)
  }
  window.addEventListener('blur', () => {
    if (!paused && document.hasFocus() && document.activeElement?.tagName === 'IFRAME') {
      if (previewFrame === undefined) {watchPreview()}
    } else {suspend()}
  }, options)
  window.addEventListener('focus', () => {
    if (previewFrame !== undefined && !paused && sameDocumentLogin()) {stopPreview(); return}
    resume()
  }, options)
  window.addEventListener('offline', () => {
    if (ended || viewer?.kind === 'guest') {return}
    suspend()
    if (!away && !document.hidden) {interrupted()}
  }, options)
  window.addEventListener('online', resume, options)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {suspend()}
    else {resume()}
  }, options)
  window.cookieStore?.addEventListener('change', sameDocumentLogin, options)
  const guard = (event: Event) => {
    if (!ended && sameDocumentLogin()) {
      if (!paused) {return}
      if (recovery?.open && event.composedPath().includes(recovery)) {
        if (event.type === 'click' || event.type === 'pointerdown' || event.type === 'pointerup') {return}
        if ((event.type === 'keydown' || event.type === 'keyup') && 'key' in event && (event.key === 'Tab' || event.key === 'Enter' || event.key === ' ')) {
          event.stopImmediatePropagation()
          return
        }
      }
    }
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  for (const name of ['pointerdown', 'pointerup', 'click', 'auxclick', 'contextmenu', 'keydown', 'keyup', 'beforeinput', 'submit', 'copy', 'cut', 'paste', 'dragstart', 'drop']) {
    window.addEventListener(name, guard, { ...options, capture: true })
  }
  if (hasLogin) {watchSignOut(events.signal)}
  resume()
  return () => {
    events.abort()
    unsubscribe()
    stopPreview()
    check?.abort()
    clearTimeout(retry)
    if (recovery?.open) {recovery.close()}
    lockWorkspace()
    document.body.toggleAttribute('data-workspace-paused', false)
    document.body.inert = false
  }
}
