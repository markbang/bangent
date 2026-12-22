import type { Page } from '@playwright/test'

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

const signals = new Set(['marked', 'unmarked', 'locked', 'unlocked', 'focus', 'pagehide', 'pageshow', 'cookie-change',
  'bangent:login-changed', 'bangent:login-ended', 'bangent:login-conflict', 'replace-login', 'reload', 'other-intent',
  'watching-storage', 'getItem', 'setItem', 'removeItem', 'clear'])

const target = (url: string) => {
  const path = new URL(url).pathname
  return path === '/login' ? 'login' : path.startsWith('/s/') ? 'session' : 'other'
}

export async function watchReadingEntry(page: Page) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Page.enable')
  const { frameTree: { frame } } = await cdp.send('Page.getFrameTree')
  const events: Array<{ kind: string; [field: string]: string | number | boolean }> = []
  let dropped = 0
  const record = (kind: string, data: Record<string, string | number | boolean> = {}) => {
    if (events.length < 96) {events.push({ seq: events.length + 1, kind, ...data })}
    else {dropped++}
  }
  const ids = new Map<string | number, number>()
  const id = (key: string | number) => {
    const next = ids.get(key) ?? ids.size + 1
    ids.set(key, next)
    return next
  }
  let active = id(frame.loaderId)
  record('current', { loader: active, target: target(frame.url) })
  const requests = new Map<string, number>()
  let requestNo = 0
  const documents = new Map<number, number>()
  let intent: number | undefined
  let renderer = false
  cdp.on('Runtime.bindingCalled', ({ name, payload, executionContextId }) => {
    if (name !== 'readingEntryEvent' || !signals.has(payload)) {return}
    const doc = id(executionContextId)
    if (payload === 'marked' || payload === 'unmarked') {documents.set(doc, active)}
    const loader = documents.get(doc) ?? 'unknown'
    record(payload, { doc, loader })
    if (payload === 'replace-login' && loader === active) {intent = intent === undefined ? doc : 0}
  })
  cdp.on('Page.frameRequestedNavigation', ({ frameId, url, reason }) => {
    if (frameId !== frame.id) {return}
    record('renderer-intent', { loader: active, target: target(url), reason })
    renderer = reason === 'scriptInitiated' && target(url) === 'login'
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
    requests.set(requestId, ++requestNo)
    record('request', { loader: id(loaderId), request: requestNo, target: target(request.url), initiator: initiator.type })
  })
  cdp.on('Network.responseReceived', ({ requestId, response }) => {
    const request = requests.get(requestId)
    if (request) {record('response', { request, status: response.status })}
  })
  cdp.on('Network.loadingFailed', ({ requestId, canceled, errorText }) => {
    const request = requests.get(requestId)
    if (request) {record('failed', { request, canceled: !!canceled, aborted: errorText === 'net::ERR_ABORTED' })}
  })
  cdp.on('Page.frameNavigated', ({ frame: next }) => {
    if (next.id !== frame.id) {return}
    active = id(next.loaderId)
    intent = undefined
    renderer = false
    record('commit', { loader: active, target: target(next.url) })
  })
  cdp.on('Page.frameDetached', ({ frameId, reason }) => {if (frameId === frame.id) {record('detach', { reason })}})
  cdp.on('Page.loadEventFired', () => record('load', { loader: active }))
  await cdp.send('Network.enable')
  await cdp.send('Runtime.enable')
  await cdp.send('Runtime.addBinding', { name: 'readingEntryEvent' })
  await page.addInitScript(observeDocument)
  const marked = await page.evaluate(observeDocument)
  return {
    marked,
    record: (kind: 'clear-start' | 'clear-done' | 'reload-call' | 'reload-return' | 'reload-error') => record(kind),
    async report() {
      try {await cdp.send('Page.getFrameTree')} catch {record('unavailable')}
      return { events, dropped, cancellationCause: 'unknown' }
    },
  }
}
