import { chromium } from '@playwright/test'
import type { BrowserContext, BrowserContextOptions, Page } from '@playwright/test'

declare const __denyCapability: (kind: string) => Promise<void>

type Display = Pick<BrowserContextOptions, 'viewport' | 'colorScheme' | 'hasTouch' | 'isMobile' | 'deviceScaleFactor' | 'locale' | 'timezoneId'>
type Change = 'edit' | 'history'
type Transition = <T>(change: Change, action: () => Promise<T>) => Promise<T>
type Guard = {
  context: BrowserContext; baseURL: string; newPage: () => Promise<Page>; check: () => void
  transition: <T>(page: Page, change: Change, action: () => Promise<T>) => Promise<T>
}
type Note = (entry: {
  type: string; net: number; fetch?: number; hop?: number; kind?: string; status?: number; error?: string
  allowed?: boolean; frame?: number; loader?: number; bytes?: number
  proof?: 'loader-replaced' | 'aborted-and-refreshed' | 'aborted-before-receipt' | 'started-and-unavailable'
}) => void

type Stream = {
  kind: 'list' | 'events' | 'prompt'
  url: string; frame: string; fetch: string; loader?: string; opened?: boolean; accepted?: boolean; aborted?: boolean; terminal?: boolean
}
type Submission = {
  net: string; url: string; frame: string; loader: string; address: string
  bytes: number; response?: Stream; retired?: boolean
}
const promptPath = /^\/api\/sessions\/([\w-]+)\/prompt$/
// Only recognize the SDK's exact, terminal first-memory reply. Never retain arbitrary SSE content.
const shortReply = Buffer.from('data: {"disposition":"started"}\n\ndata: {"status":"unavailable"}\n\n')
const query = '?compact=1&openui=2&collections=1'
const invalidId = 'send: Protocol error (Fetch.continueRequest): Invalid InterceptionId.'

// A request may get a new destination after Playwright's first route.continue().
// Chromium pauses every hop, including redirects. Observe delivery separately via Network.
async function protect(page: Page, allowed: (url: string, base?: string) => boolean, fail: (reason: string) => void, note: Note) {
  const cdp = await page.context().newCDPSession(page)
  const ids = new Map<string, number>()
  const id = (key?: string) => {
    if (!key) {return 0}
    if (!ids.has(key)) {ids.set(key, ids.size + 1)}
    return ids.get(key) ?? 0
  }
  // Fetch can pause before Network announces the request. Join the two independent
  // identities only on the response; a Network receipt consumes the cancellation proof.
  const polls = new Map<string, { url: string; frame: string; loader: string; address: string; aborted?: boolean }>()
  const opened = new Map<string, { url: string; frame: string; fetch: string }>()
  const streams = new Map<string, Stream>()
  const sse = new Set<string>()
  const methods = new Map<string, string>()
  const redirected = new Set<string>()
  const pending = new Set<Promise<void>>()
  function track(done: Promise<void>) {
    pending.add(done)
    void done.finally(() => pending.delete(done))
  }
  const main = async () => (await cdp.send('Page.getFrameTree')).frameTree.frame
  let first: Submission | undefined
  let refresh: {
    change: Change; address: string; session: string; frame: string; loader: string; next?: string
    prompt?: boolean; snapshot?: boolean; old: Map<string, Stream>
  } | undefined
  cdp.on('Network.requestWillBeSent', ({ requestId, request, redirectResponse, type, documentURL, frameId, loaderId }) => {
    if (refresh) {methods.set(requestId, request.method)}
    if (redirectResponse) {
      redirected.add(requestId)
      note({ type: 'guard-hop', net: id(requestId), status: redirectResponse.status })
    } else if (!first && type === 'Fetch' && frameId && loaderId && request.method === 'POST' && allowed(request.url)) {
      const url = new URL(request.url)
      const session = url.pathname.match(promptPath)?.[1]
      const headers = new Headers(request.headers)
      if (session && !url.search && request.hasPostData && documentURL === `${url.origin}/` && headers.get('accept') === 'text/event-stream' &&
        headers.get('content-type') === 'application/json' && headers.get('x-bangent-memory-project') &&
        /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/.test(headers.get('x-bangent-memory-page') ?? '')) {
        first = { net: requestId, url: request.url, frame: frameId, loader: loaderId, address: `${url.origin}/s/${session}`, bytes: 0 }
        note({ type: 'guard-submission', kind: 'prompt', net: id(requestId), frame: id(frameId), loader: id(loaderId) })
      }
    } else if (type === 'Fetch' && frameId && loaderId && request.method === 'GET' && allowed(documentURL)) {
      const doc = new URL(documentURL)
      const session = doc.pathname.match(/^\/s\/([\w-]+)$/)?.[1]
      if (session && request.url === `${doc.origin}/api/sessions/${session}/stats`) {
        polls.set(requestId, { url: request.url, frame: frameId, loader: loaderId, address: documentURL })
        note({ type: 'guard-poll', net: id(requestId), frame: id(frameId), loader: id(loaderId) })
      }
    }
  })
  cdp.on('Network.dataReceived', ({ requestId, dataLength, data }) => {
    polls.delete(requestId)
    if (first?.net !== requestId || !dataLength) {return}
    const stream = first.response
    const end = first.bytes + dataLength
    if (first.bytes < 0 || end > shortReply.length || !data || !Buffer.from(data, 'base64').equals(shortReply.subarray(first.bytes, end)) ||
      stream?.loader !== first.loader || stream.aborted) {first.bytes = -1; return}
    first.bytes = end
    note({ type: 'guard-delivered', net: id(requestId), fetch: id(stream.fetch), kind: stream.kind, bytes: end,
      proof: end === shortReply.length ? 'started-and-unavailable' : undefined })
  })
  cdp.on('Network.loadingFinished', ({ requestId }) => {
    polls.delete(requestId)
    opened.delete(requestId)
    if (first?.net === requestId && (first.response?.terminal || first.response?.aborted)) {fail('interception')}
    if (sse.has(requestId)) {note({ type: 'guard-finished', net: id(requestId), kind: streams.get(requestId)?.kind ?? 'unknown' })}
    streams.delete(requestId)
    sse.delete(requestId)
  })
  cdp.on('Network.loadingFailed', ({ requestId, canceled, errorText, type, blockedReason, corsErrorStatus }) => {
    const aborted = canceled === true && errorText === 'net::ERR_ABORTED'
    const poll = polls.get(requestId)
    if (poll) {
      if (aborted && type === 'Fetch' && !blockedReason && !corsErrorStatus && !poll.aborted) {
        poll.aborted = true
        note({ type: 'guard-cancel', kind: 'stats', net: id(requestId), error: 'aborted' })
      } else {polls.delete(requestId)}
    }
    const active = streams.get(requestId)
    if (!sse.has(requestId) && first?.net !== requestId && active?.kind !== 'prompt') {return}
    const info = { net: id(requestId), fetch: id(active?.fetch), kind: active?.kind ?? 'unknown' }
    note({ type: 'guard-cancel', ...info, error: aborted ? 'aborted' : 'other' })
    if (first?.net === requestId) {
      const receipt = first
      if (!aborted || type !== 'Fetch' || blockedReason || corsErrorStatus || redirected.has(requestId) ||
        active?.kind !== 'prompt' || active !== receipt.response || !active.opened || !active.accepted || active.aborted || active.loader !== receipt.loader ||
        active.frame !== receipt.frame || active.url !== receipt.url || receipt.bytes !== shortReply.length) {fail('interception'); return}
      active.aborted = true
      track(main().then(frame => {
        if (frame.id !== receipt.frame || frame.loaderId !== receipt.loader || frame.url !== receipt.address || receipt.bytes !== shortReply.length) {
          fail('interception'); return
        }
        receipt.retired = true
        note({ type: 'guard-retired', ...info, frame: id(frame.id), loader: id(frame.loaderId), proof: 'started-and-unavailable' })
      }).catch(() => fail('interception')))
      return
    }
    const stream = refresh?.old.get(requestId)
    if (!stream || !aborted || !(refresh?.prompt || refresh?.next)) {fail('interception'); return}
    stream.aborted = true
  })
  cdp.on('Network.responseReceived', ({ requestId, response, frameId, loaderId, type }) => {
    if (polls.delete(requestId)) {note({ type: 'guard-received', kind: 'stats', net: id(requestId), status: response.status })}
    if (response.mimeType === 'text/event-stream') {sse.add(requestId)}
    if (response.status !== 200 || !frameId || !loaderId || redirected.has(requestId)) {return}
    const stream = streams.get(requestId)
    if (stream && stream.url === response.url && stream.frame === frameId && response.mimeType === 'text/event-stream' &&
      (stream.kind !== 'prompt' || type === 'Fetch')) {
      stream.loader = loaderId
      note({ type: 'guard-sse', net: id(requestId), fetch: id(stream.fetch), kind: stream.kind, frame: id(frameId), loader: id(loaderId) })
    }
    if (!refresh || refresh.frame !== frameId) {return}
    let kind = ''
    const method = methods.get(requestId)
    if (refresh.change === 'history' && method === 'GET' && type === 'Document' && response.url === refresh.address && loaderId !== refresh.loader) {
      refresh.next = loaderId
      kind = 'document'
    } else if (refresh.change === 'edit' && loaderId === refresh.loader) {
      if (method === 'POST' && response.url === `${refresh.session}/prompt`) {refresh.prompt = true; kind = 'prompt'}
      if (refresh.prompt && method === 'GET' && response.url === refresh.session + query) {refresh.snapshot = true; kind = 'snapshot'}
    }
    if (kind) {note({ type: 'guard-refresh', kind, net: id(requestId), frame: id(frameId), loader: id(loaderId) })}
  })
  await cdp.send('Network.enable')
  cdp.on('Fetch.requestPaused', ({ requestId, request, responseStatusCode, responseHeaders, networkId, redirectedRequestId, responseErrorReason, resourceType, frameId }) => {
    // A cross-origin redirect can restart as a new request without redirectedRequestId.
    const redirect = responseStatusCode && [301, 302, 303, 307, 308].includes(responseStatusCode)
      && responseHeaders?.some(({ name, value }) => name.toLowerCase() === 'location' && !allowed(value, request.url))
    const pass = !redirect && allowed(request.url)
    const url = URL.parse(request.url)
    const list = url?.pathname === '/api/sessions' && !url.search
    const events = url?.search === query && /^\/api\/sessions\/[\w-]+\/events$/.test(url.pathname)
    const direct = pass && resourceType === 'XHR' && !redirectedRequestId
    const read = direct && request.method === 'GET'
    const prompt = direct && request.method === 'POST' && url && !url.search && promptPath.test(url.pathname)
    const kind = prompt ? 'prompt' : read && events ? 'events' : read && list ? 'list' : undefined
    const stats = read && url && !url.search && /^\/api\/sessions\/[\w-]+\/stats$/.test(url.pathname)
    const phase = responseErrorReason ? 'error' : responseStatusCode !== undefined ? 'response' : 'request'
    const start = networkId && opened.get(networkId)
    if (networkId) {opened.delete(networkId)}
    const poll = networkId && stats && start && start.fetch === requestId && start.frame === frameId && start.url === request.url &&
      phase === 'response' && responseStatusCode === 200 && responseHeaders?.some(h => h.name.toLowerCase() === 'content-type' &&
        h.value.split(';')[0].trim() === 'application/json') ? polls.get(networkId) : undefined
    if (kind && networkId && phase === 'request') {
      streams.set(networkId, { kind, url: request.url, frame: frameId, fetch: requestId })
    }
    const stream = networkId && kind && !redirected.has(networkId) ? streams.get(networkId) : undefined
    const same = stream && stream.kind === kind && stream.frame === frameId && stream.fetch === requestId && stream.url === request.url
    const info = { net: id(networkId), fetch: id(requestId), hop: id(redirectedRequestId), kind: kind ?? resourceType,
      frame: id(frameId), allowed: pass, status: responseStatusCode }
    if (stream || stats || !pass || responseErrorReason || redirectedRequestId) {
      note({ ...info, type: `guard-${phase}`, error: responseErrorReason })
    }
    // Fetch can release a short response before Network has armed byte delivery.
    const submission = prompt && first && first.net === networkId && first.frame === frameId && first.url === request.url ? first : undefined
    let observing: Promise<void> | undefined
    if (stream && same && submission && phase === 'response' && responseStatusCode === 200 &&
      responseHeaders?.some(h => h.name.toLowerCase() === 'content-type' && h.value.split(';')[0].trim() === 'text/event-stream')) {
      observing = cdp.send('Network.streamResourceContent', { requestId: submission.net }).then(({ bufferedData }) => {
        if (bufferedData !== '') {throw new Error('guard:late-subscription')}
        submission.response = stream
        note({ ...info, type: 'guard-observing' })
      })
    }
    const resume = () => pass ? cdp.send('Fetch.continueRequest', { requestId })
      : cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' })
    const action = observing ? observing.then(resume) : resume()
    if (!pass) {fail(redirect ? 'redirect' : 'http')}
    // Chromium can pause disposal before Network reports the final bytes. This never
    // retires a request: the owning transition or submission must still prove it.
    const terminal = networkId && stream && same && responseErrorReason === 'Failed' && responseStatusCode === undefined &&
      responseHeaders === undefined && !stream.terminal && (submission?.response === stream ||
        (refresh?.old.get(networkId) === stream && (refresh.next || refresh.prompt)))
    if (terminal) {stream.terminal = true}
    else if (networkId && responseErrorReason && (sse.has(networkId) || first?.net === networkId)) {
      const cause = !stream ? 'ineligible' : !same ? 'identity' : responseErrorReason !== 'Failed' ? 'reason' :
        responseStatusCode !== undefined || responseHeaders !== undefined ? 'metadata' : refresh?.old.get(networkId) !== stream ? 'not-active' :
          stream.terminal ? 'duplicate' : 'no-refresh'
      note({ ...info, type: 'guard-denied', error: cause })
      fail('interception')
    }
    const done = action.then(() => {
      if (stats && networkId) {
        if (phase === 'request') {opened.set(networkId, { fetch: requestId, frame: frameId, url: request.url })}
        note({ ...info, type: 'guard-ok' })
      }
      if (!stream || !same) {return}
      if (phase === 'request') {stream.opened = true}
      if (phase === 'response' && responseStatusCode === 200) {stream.accepted = true}
      note({ ...info, type: 'guard-ok' })
    }, async (error: unknown) => {
      const invalid = error instanceof Error && error.message === invalidId
      const closed = error instanceof Error && error.message.endsWith('Target page, context or browser has been closed')
      note({ ...info, type: 'guard-rejected', error: invalid ? 'invalid-id' : closed ? 'closed' : 'other' })
      if (invalid && terminal) {return}
      if (invalid && poll && networkId && poll.frame === frameId && poll.url === request.url) {
        const frame = await main().catch(() => undefined)
        if (frame?.id === poll.frame && frame.loaderId === poll.loader && frame.url === poll.address &&
          polls.get(networkId) === poll && poll.aborted && !redirected.has(networkId)) {
          polls.delete(networkId)
          note({ ...info, type: 'guard-retired', kind: 'stats', loader: id(poll.loader), proof: 'aborted-before-receipt' })
          return
        }
      }
      fail('interception')
    })
    track(done)
  })
  await cdp.send('Fetch.enable', { patterns: [{ requestStage: 'Request' }, { requestStage: 'Response' }] })
  const transition: Transition = async (change, action) => {
    const frame = await main()
    const address = page.url()
    const url = new URL(address)
    const key = url.pathname.match(/^\/s\/([\w-]+)$/)?.[1]
    if (refresh || !key || !allowed(address)) {throw new Error('guard:transition')}
    const session = `${url.origin}/api/sessions/${key}`
    const old = new Map([...streams].filter(([, s]) => s.loader === frame.loaderId && s.frame === frame.id && s.opened && s.accepted &&
      (s.url === `${session}/events${query}` || (change === 'history' && s.url === `${url.origin}/api/sessions`))))
    if (new Set([...old.values()].map(s => s.url)).size !== old.size) {fail('interception'); throw new Error('guard:interception')}
    for (const [net, s] of old) {note({ type: 'guard-active', net: id(net), fetch: id(s.fetch), kind: change, loader: id(s.loader) })}
    methods.clear()
    refresh = { change, address, session, frame: frame.id, loader: frame.loaderId, old }
    let verified = false
    try {
      const result = await action()
      const current = await main()
      await Promise.all(pending)
      for (const [networkId, stream] of old) {
        // A reload replaces the entire loader; Chrome need not emit loadingFailed on unload.
        if (change === 'edit' && !stream.terminal && !stream.aborted) {continue}
        const proven = change === 'history' ? refresh.next === current.loaderId :
          stream.aborted && refresh.snapshot && current.loaderId === frame.loaderId
        if (!proven || current.id !== frame.id || page.url() !== address) {fail('interception'); break}
        streams.delete(networkId)
        note({ type: 'guard-retired', net: id(networkId), fetch: id(stream.fetch), kind: change, frame: id(current.id), loader: id(current.loaderId),
          proof: change === 'history' ? 'loader-replaced' : 'aborted-and-refreshed' })
      }
      verified = true
      return result
    } finally {
      if (!verified && [...old.values()].some(s => s.terminal || s.aborted)) {fail('interception')}
      refresh = undefined
    }
  }
  const drain = async () => {
    await Promise.all(pending)
    if (first?.response && (first.response.terminal || first.response.aborted) && (!first.retired || first.bytes !== shortReply.length)) {
      fail('interception')
    }
  }
  return { transition, drain }
}

async function restrictCapabilities(context: BrowserContext, fail: (reason: string) => void) {
  await context.routeWebSocket(/.*/, async socket => {
    fail('websocket')
    await socket.close({ code: 1008 })
  })
  context.on('serviceworker', () => fail('service-worker'))
  await context.exposeBinding('__denyCapability', (_, kind: unknown) => fail(kind === 'service-worker' ? kind : 'worker-or-transport'))
  await context.addInitScript(() => {
    const deny = __denyCapability
    // Production feature-detects SW with `in`. Advertise no SW; a direct
    // registration must still fail rather than Playwright's resolved no-op.
    if ('serviceWorker' in navigator) {
      const parent = {}
      Object.setPrototypeOf(parent, Navigator.prototype)
      Object.setPrototypeOf(navigator, new Proxy(parent, {
        has: (target, key) => key !== 'serviceWorker' && Reflect.has(target, key),
      }))
      Object.defineProperty(ServiceWorkerContainer.prototype, 'register', { configurable: false, writable: false, value: async () => {
        await deny('service-worker')
        throw new DOMException('Service workers disabled', 'SecurityError')
      } })
    }
    // These create independent network clients outside the page's Fetch target.
    const scope: typeof globalThis & { webkitRTCPeerConnection?: typeof RTCPeerConnection } = globalThis
    for (const key of ['Worker', 'SharedWorker', 'WebTransport', 'RTCPeerConnection', 'webkitRTCPeerConnection'] as const) {
      const api = scope[key]
      if (typeof api === 'function') {
        Object.defineProperty(globalThis, key, { value: new Proxy(api, { construct() {
          void deny('worker-or-transport')
          throw new DOMException('Independent network client disabled', 'SecurityError')
        } }) })
      }
    }
  })
}

/** One supervised driver, one fresh browser. Only signIn uses context.request (no redirects). */
export async function withGuard<T>(run: (guard: Guard) => Promise<T>, options: Display = {}, note: Note = () => {}): Promise<T> {
  const { HOME, TMPDIR, CHROMIUM_PATH, BANGENT_BASE_URL: baseURL } = process.env
  if (process.env.CI || !HOME || HOME !== process.cwd() || !TMPDIR?.startsWith(`${HOME}/`) || !CHROMIUM_PATH?.startsWith('/')
    || !baseURL || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(baseURL) || URL.parse(baseURL)?.origin !== baseURL) {
    throw new Error('guard:environment')
  }
  const allowed = (url: string, base?: string) => {
    const target = URL.parse(url, base)
    return target?.protocol === 'http:' && target.origin === baseURL && !target.username && !target.password
  }
  const browser = await chromium.launch({
    executablePath: CHROMIUM_PATH, headless: true,
    env: { HOME, TMPDIR, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', TZ: 'UTC' },
    // Network-service backstop for speculative connections and other targets:
    // only this exact origin goes direct, not Chromium's implicit loopback set.
    args: ['--proxy-server=http://blocked.invalid:9', `--proxy-bypass-list=<-loopback>;${baseURL}`,
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--disable-quic', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'],
  })
  const violation = Promise.withResolvers<never>()
  let problem: Error | undefined
  const fail = (reason: string) => {
    problem ??= new Error(`guard:${reason}`)
    violation.reject(problem)
  }
  const check = () => { if (problem) {throw problem} }
  try {
    const { viewport, colorScheme, hasTouch, isMobile, deviceScaleFactor, locale, timezoneId } = options
    const context = await browser.newContext({ baseURL, serviceWorkers: 'block', acceptDownloads: false,
      viewport, colorScheme, hasTouch, isMobile, deviceScaleFactor, locale, timezoneId })
    if (context.pages().length || context.serviceWorkers().length || (await context.cookies()).length) {throw new Error('guard:dirty')}
    await context.route(/.*/, async route => {
      if (allowed(route.request().url())) {return route.continue()}
      fail('http')
      await route.abort('blockedbyclient')
    })
    await restrictCapabilities(context, fail)
    let opening = 0
    context.on('page', () => {
      if (opening === 0) {fail('unexpected-page')}
      else {opening--}
    })
    const protections = new Map<Page, Awaited<ReturnType<typeof protect>>>()
    const transition: Guard['transition'] = async (page, change, action) => {
      const protection = protections.get(page)
      if (!protection) {throw new Error('guard:page')}
      return protection.transition(change, action)
    }
    const newPage = async () => {
      check()
      opening++
      try {
        const page = await context.newPage()
        protections.set(page, await protect(page, allowed, fail, note))
        return page
      } catch (error) {
        fail('page')
        throw error
      }
    }
    const result = await Promise.race([run({ context, baseURL, newPage, check, transition }), violation.promise])
    for (const { drain } of protections.values()) {await drain()}
    check()
    note({ type: 'guard-close', net: 0 })
    await context.close()
    for (const { drain } of protections.values()) {await drain()}
    check()
    return result
  } catch (error) {
    throw problem ?? error
  } finally {
    await browser.close()
  }
}
