import type { Page } from '@playwright/test'
import { reloadEvidence, retired } from './reading-entry-proof'
import type { EntryEvent, Loss } from './reading-entry-proof'

declare const readingEntryEvent: (kind: string) => void

// One CDP stream for both the retiring document and its successors. Do not intercept navigation.
function observeDocument(oldTitle?: string) {
  if (window !== window.top || location.protocol === 'about:') {return}
  const emit = readingEntryEvent
  const entry: unknown = history.state
  const marked = !!entry && typeof entry === 'object' && 'privateVisit' in entry
  const visit = marked ? entry.privateVisit : undefined
  if (!marked) {emit('unmarked')}
  else if (typeof visit === 'string' && /^[0-9a-f]{64}$/.test(visit)) {emit(`visit:${visit}`)}
  else {emit('unavailable')}
  if (oldTitle) {
    const home = location.href === `${location.origin}/`
    const check = () => {
      const text = document.body?.textContent ?? ''
      // The same owner can see the session in the new login's list, never an open conversation.
      const privateView = home
        ? document.querySelector('aside [aria-current="page"], [data-testid="user-message"], [data-testid="assistant-message"]')
        : text.includes(oldTitle) || document.querySelector('[data-testid="chat-page"]')
      if (document.title.includes(oldTitle) || document.title.includes('QuietAlpha') || text.includes('QuietAlpha') || privateView
        || (!marked && 'privateVisit' in (history.state ?? {}))) {emit('private-content')}
    }
    new MutationObserver(check).observe(document, { subtree: true, childList: true, characterData: true, attributes: true })
    check()
  }
  const lock = () => emit(document.body?.inert ? 'locked' : 'unlocked')
  const checkVisit = () => {
    const current: unknown = history.state
    if (marked && (!current || typeof current !== 'object' || !('privateVisit' in current) || current.privateVisit !== visit)) {emit('unavailable')}
  }
  if (document.body) {lock()}
  new MutationObserver(changes => {
    // Observe intermediate body states too: an unlock and relock can share a mutation batch.
    const body = changes.filter(change => change.target === document.body)
    for (const change of body.slice(1)) {emit(change.oldValue === null ? 'unlocked' : 'locked')}
    lock()
  }).observe(document, { subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ['inert'] })
  for (const kind of ['focus', 'pagehide', 'pageshow', 'bangent:login-changed', 'bangent:login-ended', 'bangent:login-conflict']) {
    window.addEventListener(kind, () => {
      if (kind === 'bangent:login-ended') {checkVisit(); lock()}
      emit(kind)
      lock()
    }, kind !== 'bangent:login-ended')
  }
  window.addEventListener('submit', event => {
    if (event.isTrusted && location.href === `${location.origin}/login`) {emit('login-submit')}
    else {emit('other-intent')}
  }, true)
  window.cookieStore?.addEventListener('change', () => emit('cookie-change'), true)
  if (!window.navigation) {emit('unavailable')}
  window.navigation?.addEventListener('navigateerror', () => emit('failed'))
  window.navigation?.addEventListener('navigate', event => {
    if (!event.isTrusted) {return}
    // The router stamps the current entry via replaceState, not a cross-document replace.
    if (event.destination.sameDocument && event.navigationType === 'replace' && event.destination.url === location.href) {return}
    checkVisit()
    const cross = event.destination.sameDocument === false
    const login = cross && event.destination.url === `${location.origin}/login` && event.navigationType === 'replace'
    const home = cross && event.destination.url === `${location.origin}/` && event.navigationType === 'replace'
    const reload = cross && event.destination.url === location.href && event.navigationType === 'reload'
    if (event.defaultPrevented || event.signal.aborted) {emit('failed')}
    event.signal.addEventListener('abort', () => emit('failed'), { once: true })
    emit(login ? 'replace-login' : home ? 'replace-home' : reload ? 'reload' : 'other-intent')
    lock()
  })
  const savedKeys = new Set(Object.keys(localStorage))
  const prefix = 'bangent:reading-position:v2:'
  const control = prefix + 'f'.repeat(64)
  const positions = [...savedKeys].filter(key => key.startsWith(prefix) && key !== control)
  if (savedKeys.has(control)) {emit('control-present')}
  for (const method of ['getItem', 'setItem', 'removeItem', 'clear'] as const) {
    Object.defineProperty(Storage.prototype, method, { value: new Proxy(Storage.prototype[method], {
      apply(original: (...values: Array<string>) => string | null | void, storage: Storage, args: Array<string>) {
        if (storage === localStorage && (method === 'clear' || savedKeys.has(args[0]) || String(args[0]).startsWith('bangent:reading-position:'))) {
          lock()
          emit(args[0] === control ? 'control-access' : method)
        }
        const removing = storage === localStorage && method === 'removeItem' && positions.length === 1
          && positions[0] === args[0] && Object.keys(storage).includes(args[0])
        if (removing) {checkVisit()}
        const result = original.apply(storage, args)
        if (removing && !Object.keys(storage).includes(args[0])) {emit('reading-cleared')}
        return result
      },
    }) })
  }
  emit('watching-storage')
  return marked && !document.body?.inert
}

// Exercise both controls and the submit hit target, without submitting credentials or changing login.
export async function checkLogin(page: Page, oldTitle: string) {
  const form = page.getByTestId('login').locator('form')
  const email = form.getByTestId('login-email')
  const password = form.getByTestId('login-password')
  await email.click({ trial: true })
  await email.fill('reader@example.invalid')
  await password.click({ trial: true })
  await password.fill('not-a-login')
  await form.getByTestId('login-submit').click({ trial: true })
  await form.evaluate((element, old) => {
    const email = element.querySelector<HTMLInputElement>('input[type=email]')
    const password = element.querySelector<HTMLInputElement>('input[type=password]')
    const button = element.querySelector<HTMLButtonElement>('button[type=submit]')
    if (location.href !== `${location.origin}/login` || 'privateVisit' in (history.state ?? {}) || document.body.inert
      || !button || button.disabled || button.form !== element || !button.form.checkValidity()
      || !email || email.form !== element || email.disabled || email.readOnly || email.value !== 'reader@example.invalid'
      || !password || password.form !== element || password.disabled || password.readOnly || password.value !== 'not-a-login'
      || document.title.includes(old) || document.title.includes('QuietAlpha') || document.body.innerText.includes(old) || document.body.innerText.includes('QuietAlpha')
      || document.querySelector('[data-testid="chat-page"]')) {throw new Error('reading entry: unusable or non-neutral login')}
    readingEntryEvent('login-ready')
  }, oldTitle)
}

export async function checkHome(page: Page) {
  await page.evaluate(() => {
    if (location.href !== `${location.origin}/` || 'privateVisit' in (history.state ?? {}) || document.body.inert
      || document.querySelector('aside [aria-current="page"]') || document.body.innerText.includes('QuietAlpha')) {
      throw new Error('reading entry: non-neutral home')
    }
    readingEntryEvent('home-ready')
  })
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
  window.addEventListener('bangent:login-changed', () => {
    // Registered after the workspace: even a synchronous return without locking is a failure.
    if (!document.body.inert || getComputedStyle(document.body).visibility !== 'hidden' || document.title !== 'bangent') {emit('private-content')}
    sample()
  })
  window.addEventListener('bangent:login-ended', sample)
  window.addEventListener('pagehide', sample)
  emit('sample-start')
  paint()
}

const signals = new Set(['sample-start', 'sample-error', 'unmarked', 'locked', 'unlocked', 'focus', 'pagehide', 'pageshow', 'cookie-change',
  'private-content', 'reading-cleared', 'unavailable', 'failed', 'login-ready', 'login-submit', 'replace-home', 'home-ready',
  'control-present', 'control-access',
  'bangent:login-changed', 'bangent:login-ended', 'bangent:login-conflict', 'replace-login', 'reload', 'other-intent',
  'watching-storage', 'getItem', 'setItem', 'removeItem', 'clear'])

type ReloadStage =
  | { kind: 'document-finished'; request: number }
  | { kind: 'init' | 'DOMContentLoaded' | 'firstPaint' | 'firstContentfulPaint'; loader: number | 'unknown' }
  | { kind: 'filtered-main-context' | 'unattributed-context' | 'unattributed-init' | 'unattributed-guest-read' }

type EntryFrame = { id: string; loaderId: string; url: string; urlFragment?: string; unreachableUrl?: string }
type EntryNetwork = { frameId?: string; requestId: string; loaderId: string; type?: string }

// Both the live CDP session and the in-memory source must supply the fields the probe reads.
export type EntryInputs = {
  'Runtime.executionContextCreated': { context: { id: number; uniqueId: string; auxData?: Record<string, string | boolean> } }
  'Runtime.executionContextDestroyed': { executionContextId: number }
  'Runtime.executionContextsCleared': void
  'Runtime.exceptionThrown': { timestamp: number }
  'Runtime.bindingCalled': { name: string; payload: string; executionContextId: number }
  'Page.frameRequestedNavigation': { frameId: string; url: string; reason: string; disposition: string }
  'Page.frameStartedNavigating': { frameId: string; url: string; loaderId: string; navigationType: string }
  'Page.navigatedWithinDocument': { frameId: string; url: string; navigationType: string }
  'Page.frameNavigated': { frame: EntryFrame }
  'Page.frameDetached': { frameId: string; reason: string }
  'Page.lifecycleEvent': { frameId: string; name: string; loaderId: string }
  'Network.requestWillBeSent': EntryNetwork & {
    request: { method: string; url: string; urlFragment?: string }; initiator: { type: string }; redirectResponse?: { status: number }
  }
  'Network.responseReceived': EntryNetwork & {
    response: { url: string; status: number; fromDiskCache?: boolean; fromPrefetchCache?: boolean; fromServiceWorker?: boolean }
  }
  'Network.loadingFinished': { requestId: string }
  'Network.loadingFailed': { requestId: string; canceled?: boolean; errorText: string; type: string; blockedReason?: string; corsErrorStatus?: object }
}

type Acknowledgement = Promise<Record<string, never>>
type EntrySession = {
  on<K extends keyof EntryInputs>(name: K, listener: (event: EntryInputs[K]) => void): void
  send(method: 'Page.getFrameTree'): Promise<{ frameTree: { frame: EntryFrame } }>
  send(method: 'Page.enable' | 'Network.enable' | 'Runtime.enable'): Acknowledgement
  send(method: 'Page.setLifecycleEventsEnabled', options: { enabled: boolean }): Acknowledgement
  send(method: 'Runtime.addBinding', options: { name: string }): Acknowledgement
  send(method: 'Page.reload', options: { loaderId: string }): Acknowledgement
}

type EntryPage<T> = {
  context(): { newCDPSession(page: T): Promise<EntrySession> }
  addInitScript(script: typeof observeDocument, title?: string): ReturnType<Page['addInitScript']> | Promise<void>
  evaluate(script: typeof observeDocument, title: undefined): Promise<boolean | undefined>
  evaluate(script: typeof sampleRetirement, title: string): Promise<void>
}

export async function watchReadingEntry<T extends EntryPage<T>>(page: T, oldTitle?: string, sample = false) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Page.enable')
  const { frameTree: { frame } } = await cdp.send('Page.getFrameTree')
  const origin = new URL(frame.url).origin
  const login = `${origin}/login`
  const target = (url: string) => {
    if (url === login) {return 'login'}
    if (url === `${origin}/`) {return 'home'}
    return (url === frame.url || frame.url === 'about:blank') && new URL(url).pathname.startsWith('/s/') ? 'session' : 'other'
  }
  const events: Array<EntryEvent> = []
  const dropped = 0
  let change = Promise.withResolvers<void>()
  const record = (kind: string, data: Record<string, string | number | boolean> = {}) => {
    events.push({ seq: events.length + 1, kind, ...data })
    change.resolve()
    change = Promise.withResolvers<void>()
  }
  // Receipt order only. Never allocate proof IDs, attribute a context to the active loader, or wake the waiter.
  let stages: Array<ReloadStage & { after: number }> | undefined
  const note = (stage: ReloadStage) => {stages?.push({ after: events.length, ...stage })}
  const ids = new Map<string, number>()
  const id = (key: string) => {
    if (!key) {record('unavailable')}
    const next = ids.get(key) ?? ids.size + 1
    ids.set(key, next)
    return next
  }
  let active = id(frame.loaderId)
  let url = frame.url + (frame.urlFragment ?? '')
  record('current', { loader: active, target: target(url) })
  const requests = new Map<string, number>()
  const identity = `${origin}/api/auth/me`
  const queries = new Map<string, { request: number; kind: 'identity' | 'sign-in' }>()
  const signIn = `${origin}/api/auth/login`
  const thread = `/api/sessions/${new URL(frame.url).pathname.slice(3)}`
  let requestNo = 0
  const contexts = new Map<number, { doc: number; loader: number }>()
  cdp.on('Runtime.executionContextCreated', ({ context }) => {
    if (context.auxData?.frameId !== frame.id || !context.auxData.isDefault) {
      if (!context.auxData?.frameId) {note({ kind: 'unattributed-context' })}
      else if (context.auxData.frameId === frame.id) {note({ kind: 'filtered-main-context' })}
      return
    }
    if (!context.uniqueId || contexts.has(context.id)) {record('unavailable'); return}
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
  cdp.on('Runtime.exceptionThrown', () => record('exception'))
  let intent: number | undefined
  let renderer: string | false | undefined
  let pendingClearReload = false
  const invalidSource = (doc: number) => events.some(event =>
    (event.doc === doc && (event.kind === 'context-end' || event.kind === 'pagehide'))
    || ['unavailable', 'failed', 'other-intent', 'redirect', 'detach', 'reload-error', 'proof-error'].includes(event.kind))
  let visit: string | undefined
  cdp.on('Runtime.bindingCalled', ({ name, payload, executionContextId }) => {
    if (name !== 'readingEntryEvent') {return}
    const context = contexts.get(executionContextId)
    if (!context) {
      if (stages && (payload === 'unmarked' || /^visit:[0-9a-f]{64}$/.test(payload) || payload === 'watching-storage')) {
        note({ kind: 'unattributed-init' })
      }
      record('unavailable'); return
    }
    const { doc, loader } = context
    if (/^sample:[01]{6}$/.test(payload)) {
      const [inert, hidden, neutralTitle, noTitle, noText, noChat] = payload.slice(7).split('').map(bit => bit === '1')
      record('sample', { doc, loader, inert, hidden, neutralTitle, noTitle, noText, noChat })
      return
    }
    if (/^visit:[0-9a-f]{64}$/.test(payload)) {
      visit ??= payload
      record(visit === payload ? 'marked' : 'unavailable', { doc, loader })
      return
    }
    if (!signals.has(payload)) {record('unavailable'); return}
    record(payload, { doc, loader })
    if ((payload === 'replace-login' || payload === 'replace-home') && loader === active) {
      intent = intent === undefined && events.some(event => event.kind === 'bangent:login-ended' && event.doc === doc) ? doc : 0
    }
  })
  cdp.on('Page.frameRequestedNavigation', ({ frameId, url, reason, disposition }) => {
    if (frameId !== frame.id) {return}
    const currentTab = disposition === 'currentTab'
    record('renderer-intent', { loader: active, target: target(url), reason, currentTab })
    renderer = renderer === undefined && !!intent && currentTab && reason === 'scriptInitiated' && target(url)
  })
  cdp.on('Page.frameStartedNavigating', ({ frameId, url, loaderId, navigationType }) => {
    if (frameId !== frame.id) {return}
    const destination = target(url)
    const fresh = !!loaderId && !ids.has(loaderId)
    // A matching renderer request AND a trusted replace event identify a candidate, not the cause of a cancellation.
    const candidate = renderer === destination && intent && fresh && (destination === 'login' || destination === 'home') && navigationType === 'differentDocument'
      && !invalidSource(intent) ? intent : 'unknown'
    record('start', { loader: id(loaderId), target: destination, navigationType, candidate })
    // Only our pending reload can intervene. Duplicate replaces and competing renderer requests stay ambiguous.
    if (!pendingClearReload || !fresh || destination !== 'session' || navigationType !== 'reload') {
      intent = undefined
      renderer = undefined
    }
    pendingClearReload = false
  })
  cdp.on('Page.navigatedWithinDocument', event => {
    if (event.frameId === frame.id && (event.navigationType !== 'historyApi' || event.url !== url)) {record('other-intent')}
  })
  cdp.on('Network.requestWillBeSent', ({ frameId, requestId, loaderId, type, request, initiator, redirectResponse }) => {
    const path = new URL(request.url).pathname
    if (!frameId && (type === 'Document' || path.startsWith('/api/'))) {record('unavailable')}
    if (!frameId && path.startsWith('/api/shared/')) {note({ kind: 'unattributed-guest-read' })}
    if (frameId !== frame.id) {return}
    if (path.startsWith('/api/shared/')) {record('guest-read')}
    if (path === thread || path.startsWith(`${thread}/`)) {record('thread-read')}
    const post = request.url === signIn && request.method === 'POST' && events.some(event => event.kind === 'login-submit')
    if (!post && path.startsWith('/api/') && !['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {record('api-write')}
    if (type !== 'Document' && request.url !== identity && !post) {return}
    if (!loaderId || !requestId || (!post && request.method !== 'GET') || request.urlFragment || queries.has(requestId)) {record('unavailable')}
    if (redirectResponse) {record('redirect', { request: requests.get(requestId) ?? 'unknown', status: redirectResponse.status })}
    else if (requests.has(requestId)) {record('unavailable')}
    if (request.url === identity || post) {
      if (type !== 'Fetch') {record('unavailable')}
      const kind = post ? 'sign-in' : 'identity'
      queries.set(requestId, { request: ++requestNo, kind })
      record(`${kind}-request`, { loader: id(loaderId), request: requestNo })
      return
    }
    requests.set(requestId, ++requestNo)
    record('request', { loader: id(loaderId), request: requestNo, target: target(request.url), initiator: initiator.type })
  })
  cdp.on('Network.responseReceived', ({ requestId, response, loaderId, frameId, type }) => {
    const request = requests.get(requestId)
    const query = queries.get(requestId)
    if (query || (frameId === frame.id && (response.url === identity || response.url === signIn))) {
      if (!query || frameId !== frame.id || type !== 'Fetch' || response.url !== (query.kind === 'identity' ? identity : signIn)
        || response.fromDiskCache || response.fromPrefetchCache || response.fromServiceWorker) {record('unavailable'); return}
      record(query.kind, { loader: id(loaderId), request: query.request, status: response.status })
    }
    if (request || (type === 'Document' && (!frameId || frameId === frame.id))) {
      if (!request || frameId !== frame.id || type !== 'Document') {record('unavailable'); return}
      record('response', { request, loader: id(loaderId), target: target(response.url), status: response.status })
    }
  })
  cdp.on('Network.loadingFinished', ({ requestId }) => {
    const request = requests.get(requestId)
    if (request) {note({ kind: 'document-finished', request }); record('finished', { request })}
  })
  cdp.on('Network.loadingFailed', ({ requestId, canceled, errorText, type, blockedReason, corsErrorStatus }) => {
    const request = requests.get(requestId) ?? queries.get(requestId)?.request
    if (!request && type !== 'Document') {return}
    const error = /^net::ERR_[A-Z0-9_]{1,48}$/.test(errorText) ? errorText : 'loadingFailed'
    const kind = type === 'Document' && requests.has(requestId) && events.some(event => event.kind === 'reload-call') ? 'document-failed' : 'failed'
    record(kind, { request: request ?? 'unknown', canceled: !!canceled, blocked: !!blockedReason || !!corsErrorStatus, aborted: error === 'net::ERR_ABORTED', error })
  })
  cdp.on('Page.frameNavigated', ({ frame: next }) => {
    if (next.id !== frame.id) {return}
    active = id(next.loaderId)
    intent = undefined
    pendingClearReload = false
    renderer = undefined
    url = next.url + (next.urlFragment ?? '')
    record('commit', { loader: active, target: next.unreachableUrl ? 'other' : target(url) })
  })
  cdp.on('Page.frameDetached', ({ frameId, reason }) => {if (frameId === frame.id) {record('detach', { reason })}})
  cdp.on('Page.lifecycleEvent', ({ frameId, name, loaderId }) => {
    if (frameId === frame.id && name === 'load') {record('load', { loader: id(loaderId) })}
    if (frameId === frame.id && (name === 'init' || name === 'DOMContentLoaded' || name === 'firstPaint' || name === 'firstContentfulPaint')) {
      note({ kind: name, loader: ids.get(loaderId) ?? 'unknown' })
    }
  })
  await cdp.send('Page.setLifecycleEventsEnabled', { enabled: true })
  await cdp.send('Network.enable')
  await cdp.send('Runtime.enable')
  await cdp.send('Runtime.addBinding', { name: 'readingEntryEvent' })
  await page.addInitScript(observeDocument, oldTitle)
  const marked = await page.evaluate(observeDocument, undefined)
  if (sample && oldTitle) {await page.evaluate(sampleRetirement, oldTitle)}
  return {
    marked,
    record: (kind: 'clear-start' | 'clear-done' | 'revoke-start' | 'revoke-done' | 'gate-enter' | 'sample-check' | 'gate-release') => {
      if (kind === 'clear-start') {stages = []}
      record(kind)
    },
    retired: () => retired({ events, dropped }),
    failureStages: () => stages && { observed: stages, truncated: false, unobserved: 'unknown' },
    async reload(loss: Loss) {
      pendingClearReload = loss === 'clear' && active === ids.get(frame.loaderId)
      record('reload-call', { loader: id(frame.loaderId) })
      try {await cdp.send('Page.reload', { loaderId: frame.loaderId }); record('reload-ack')}
      catch (error) {record('reload-error'); throw error}
      try {
        let proof = reloadEvidence({ events, dropped }, loss, 'load')
        while (!proof) {
          await change.promise
          proof = reloadEvidence({ events, dropped }, loss, 'load')
        }
        record('reload-return', proof)
      } catch (error) {record('proof-error'); throw error}
    },
    async report() {
      try {
        const { frameTree: { frame: last } } = await cdp.send('Page.getFrameTree')
        if (last.id !== frame.id || id(last.loaderId) !== active || last.url + (last.urlFragment ?? '') !== url || last.unreachableUrl) {
          record('unavailable')
        }
      } catch {record('unavailable')}
      return { events: events.slice(), dropped, cancellationCause: 'unknown' }
    },
  }
}
