import type { Page } from '@playwright/test'
import { reloadEvidence, retired } from './reading-entry-proof'
import type { EntryEvent } from './reading-entry-proof'

declare const readingEntryEvent: (kind: string) => void

// One CDP stream for both the retiring document and its successors. Do not intercept navigation.
function observeDocument() {
  if (window !== window.top || location.protocol === 'about:') {return}
  const emit = readingEntryEvent
  const entry: unknown = history.state
  const marked = !!entry && typeof entry === 'object' && 'privateVisit' in entry && !!entry.privateVisit
  emit(marked ? 'marked' : 'unmarked')
  const lock = () => emit(document.body?.inert ? 'locked' : 'unlocked')
  if (document.body) {lock()}
  new MutationObserver(lock).observe(document, { subtree: true, attributes: true, attributeFilter: ['inert'] })
  for (const kind of ['focus', 'pagehide', 'pageshow', 'bangent:login-changed', 'bangent:login-ended', 'bangent:login-conflict']) {
    window.addEventListener(kind, () => {emit(kind); lock()}, true)
  }
  window.cookieStore?.addEventListener('change', () => emit('cookie-change'), true)
  window.navigation?.addEventListener('navigate', event => {
    if (!event.isTrusted) {return}
    const login = event.destination.url === `${location.origin}/login`
    emit(login && event.navigationType === 'replace' ? 'replace-login' : event.navigationType === 'reload' ? 'reload' : 'other-intent')
    lock()
  })
  const savedKeys = new Set(Object.keys(localStorage))
  for (const method of ['getItem', 'setItem', 'removeItem', 'clear'] as const) {
    Object.defineProperty(Storage.prototype, method, { value: new Proxy(Storage.prototype[method], {
      apply(original: (...values: Array<string>) => string | null | void, storage: Storage, args: Array<string>) {
        if (storage === localStorage && (method === 'clear' || savedKeys.has(args[0]) || String(args[0]).startsWith('bangent:reading-position:'))) {
          lock()
          emit(method)
        }
        return original.apply(storage, args)
      },
    }) })
  }
  emit('watching-storage')
  return marked && !document.body?.inert
}

// Arm only in the original document. Don't depend on a new evaluation round-trip during navigation.
function sampleRetirement(old: string) {
  const emit = readingEntryEvent
  const sample = () => {
    try {
      const body = document.body
      const text = body.innerText
      emit('sample:' + [body.inert, getComputedStyle(body).visibility === 'hidden', document.title === 'bangent',
        !text.includes(old), !text.includes('QuietAlpha'), !document.querySelector('[data-testid="chat-page"]')].map(Number).join(''))
    } catch (error) {emit('sample-error'); throw error}
  }
  const paint = () => {sample(); requestAnimationFrame(paint)}
  new MutationObserver(sample).observe(document, { subtree: true, childList: true, characterData: true, attributes: true })
  emit('sample-start')
  paint()
}

const signals = new Set(['sample-start', 'sample-error', 'marked', 'unmarked', 'locked', 'unlocked', 'focus', 'pagehide', 'pageshow', 'cookie-change',
  'bangent:login-changed', 'bangent:login-ended', 'bangent:login-conflict', 'replace-login', 'reload', 'other-intent',
  'watching-storage', 'getItem', 'setItem', 'removeItem', 'clear'])

export async function watchReadingEntry(page: Page, oldTitle?: string) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Page.enable')
  const { frameTree: { frame } } = await cdp.send('Page.getFrameTree')
  const login = `${new URL(frame.url).origin}/login`
  const target = (url: string) => {
    if (url === login) {return 'login'}
    return (url === frame.url || frame.url === 'about:blank') && new URL(url).pathname.startsWith('/s/') ? 'session' : 'other'
  }
  const events: Array<EntryEvent> = []
  let dropped = 0
  let change = Promise.withResolvers<void>()
  const record = (kind: string, data: Record<string, string | number | boolean> = {}) => {
    if (events.length < 96) {events.push({ seq: events.length + 1, kind, ...data })}
    else {dropped++}
    change.resolve()
    change = Promise.withResolvers<void>()
  }
  const ids = new Map<string, number>()
  const id = (key: string) => {
    const next = ids.get(key) ?? ids.size + 1
    ids.set(key, next)
    return next
  }
  let active = id(frame.loaderId)
  record('current', { loader: active, target: target(frame.url) })
  const requests = new Map<string, number>()
  let requestNo = 0
  const contexts = new Map<number, { doc: number; loader: number }>()
  cdp.on('Runtime.executionContextCreated', ({ context }) => {
    if (context.auxData?.frameId !== frame.id || !context.auxData.isDefault) {return}
    const document = { doc: id(`context:${context.uniqueId}`), loader: active }
    contexts.set(context.id, document)
    record('context', document)
  })
  const end = (key: number) => {
    const context = contexts.get(key)
    if (context) {record('context-end', context); contexts.delete(key)}
  }
  cdp.on('Runtime.executionContextDestroyed', event => end(event.executionContextId))
  cdp.on('Runtime.executionContextsCleared', () => contexts.forEach((_, key) => end(key)))
  let intent: number | undefined
  let renderer = false
  cdp.on('Runtime.bindingCalled', ({ name, payload, executionContextId }) => {
    if (name !== 'readingEntryEvent') {return}
    const context = contexts.get(executionContextId)
    if (!context) {record('unavailable'); return}
    const { doc, loader } = context
    if (/^sample:[01]{6}$/.test(payload)) {
      const [inert, hidden, neutralTitle, noTitle, noText, noChat] = payload.slice(7).split('').map(bit => bit === '1')
      const last = events.at(-1)
      const data = { doc, loader, inert, hidden, neutralTitle, noTitle, noText, noChat }
      if (last?.kind === 'sample' && Object.entries(data).every(([key, value]) => last[key] === value)) {return}
      record('sample', data)
      return
    }
    if (!signals.has(payload)) {return}
    record(payload, { doc, loader })
    if (payload === 'replace-login' && loader === active) {intent = intent === undefined ? doc : 0}
  })
  cdp.on('Page.frameRequestedNavigation', ({ frameId, url, reason, disposition }) => {
    if (frameId !== frame.id) {return}
    const currentTab = disposition === 'currentTab'
    record('renderer-intent', { loader: active, target: target(url), reason, currentTab })
    renderer = currentTab && reason === 'scriptInitiated' && target(url) === 'login'
  })
  cdp.on('Page.frameStartedNavigating', ({ frameId, url, loaderId, navigationType }) => {
    if (frameId !== frame.id) {return}
    // A matching renderer request AND a trusted replace event identify a candidate, not the cause of a cancellation.
    const candidate = renderer && intent && target(url) === 'login' && navigationType === 'differentDocument' ? intent : 'unknown'
    record('start', { loader: id(loaderId), target: target(url), navigationType, candidate })
    intent = undefined
    renderer = false
  })
  cdp.on('Network.requestWillBeSent', ({ frameId, requestId, loaderId, type, request, initiator, redirectResponse }) => {
    if (frameId !== frame.id) {return}
    const path = new URL(request.url).pathname
    if (path.startsWith('/api/shared/')) {record('guest-read')}
    if (path.startsWith('/api/') && !['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {record('api-write')}
    if (type !== 'Document') {return}
    if (redirectResponse) {record('redirect', { request: requests.get(requestId) ?? 'unknown', status: redirectResponse.status })}
    else if (requests.has(requestId)) {record('unavailable')}
    requests.set(requestId, ++requestNo)
    record('request', { loader: id(loaderId), request: requestNo, target: target(request.url), initiator: initiator.type })
  })
  cdp.on('Network.responseReceived', ({ requestId, response, loaderId, frameId, type }) => {
    const request = requests.get(requestId)
    if (request && frameId === frame.id && type === 'Document') {
      record('response', { request, loader: id(loaderId), target: target(response.url), status: response.status })
    }
  })
  cdp.on('Network.loadingFailed', ({ requestId, canceled, errorText, type }) => {
    const request = requests.get(requestId)
    if (!request && type !== 'Document') {return}
    const error = /^net::ERR_[A-Z0-9_]{1,48}$/.test(errorText) ? errorText : 'loadingFailed'
    record('failed', { request: request ?? 'unknown', canceled: !!canceled, aborted: error === 'net::ERR_ABORTED', error })
  })
  cdp.on('Page.frameNavigated', ({ frame: next }) => {
    if (next.id !== frame.id) {return}
    active = id(next.loaderId)
    intent = undefined
    renderer = false
    record('commit', { loader: active, target: next.unreachableUrl ? 'other' : target(next.url + (next.urlFragment ?? '')) })
  })
  cdp.on('Page.frameDetached', ({ frameId, reason }) => {if (frameId === frame.id) {record('detach', { reason })}})
  cdp.on('Page.lifecycleEvent', ({ frameId, name, loaderId }) => {
    if (frameId === frame.id && name === 'load') {record('load', { loader: id(loaderId) })}
  })
  await cdp.send('Page.setLifecycleEventsEnabled', { enabled: true })
  await cdp.send('Network.enable')
  await cdp.send('Runtime.enable')
  await cdp.send('Runtime.addBinding', { name: 'readingEntryEvent' })
  await page.addInitScript(observeDocument)
  const marked = await page.evaluate(observeDocument)
  if (oldTitle) {await page.evaluate(sampleRetirement, oldTitle)}
  return {
    marked,
    record: (kind: 'clear-start' | 'clear-done' | 'gate-enter' | 'sample-check' | 'gate-release') => record(kind),
    retired: () => retired({ events, dropped }),
    // Same bare command as Playwright, but wait for *its* document, not the frame's first navigation result.
    async reload() {
      record('reload-call')
      try {
        await cdp.send('Page.reload')
        let proof = reloadEvidence({ events, dropped })
        while (!proof) {
          await change.promise
          proof = reloadEvidence({ events, dropped })
        }
        record('reload-return', proof)
      } catch (error) {record('reload-error'); throw error}
    },
    async report() {
      try {await cdp.send('Page.getFrameTree')} catch {record('unavailable')}
      return { events, dropped, cancellationCause: 'unknown' }
    },
  }
}
