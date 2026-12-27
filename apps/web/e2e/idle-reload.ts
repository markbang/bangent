import { writeSync } from 'node:fs'
import { csrfCookie, csrfHeader, loginGenerationHeader, parseCursor } from '@bangent/protocol'
import type { CurrentAnswer, SessionSnapshot } from '@bangent/protocol'
import type { Page, Request as NetworkRequest } from '@playwright/test'

function requireIdle(ok: boolean | string | undefined, code: string): asserts ok {
  if (!ok) {throw new Error(`idle:${code}`)}
}

type Read = {
  session: string
  cursor: string | null
  result: 'missing' | 'null' | 'present'
  answer?: CurrentAnswer
  idle: boolean
  linked: boolean
  get: number
}

type Get = {
  hasSignal: boolean
  aborted: boolean
  source: boolean
  state: 'pending' | 'received' | 'reading' | 'complete' | 'rejected'
}

type Receipt = {
  reload: boolean
  login: boolean
  reads: Array<Read>
  gets: Array<Get>
  streams: Array<{ after: number; cursor: string | null }>
}

declare global {
  interface Window { idleReceipt: () => Receipt }
}

type Visit = { id: string; cookie: string; csrf: string; generation: string }

function observeReload({ id, cookie, csrf, generation }: Visit) {
  if (top !== window || location.href !== `${location.origin}/s/${id}`) {return}
  const url = `${location.origin}/api/sessions/${id}`
  const me = `${location.origin}/api/auth/me`
  const query = '?compact=1&openui=2&collections=1'
  const gets: Receipt['gets'] = []
  const streams: Receipt['streams'] = []
  const reads: Array<Read> = []
  const sources = new WeakMap<object, number>()
  const token = () => document.cookie.split('; ').find(part => part.startsWith(`${cookie}=`))?.slice(cookie.length + 1)
  const original = token()
  let login: string | null = null
  let valid = !!original
  const loggedIn = () => valid && !!login && original === token()
  const browser: Window = window
  const send = browser.fetch.bind(browser)
  browser.fetch = function (input, init) {
    const target = new URL(typeof input === 'object' && 'url' in input ? input.url : String(input), location.href).href
    const sent = send(input, init)
    if (target !== me && target !== url + query && target !== `${url}/events${query}`) {return sent}
    const owner = init?.credentials === 'same-origin' && init.mode === 'same-origin' && init.redirect === 'error' &&
      (init.method ?? 'GET') === 'GET'
    if (target === me) {
      valid &&= owner && new Headers(init?.headers).get(csrf) === original
      return sent.then(response => {
        const next = response.headers.get(generation)
        valid &&= response.status === 200 && response.url === me && !response.redirected && !!next &&
          /^[A-Za-z0-9_-]{22,86}$/.test(next) && (!login || login === next)
        login = next
        return response
      })
    }
    valid &&= owner && loggedIn()
    if (target !== url + query) {
      streams.push({ after: reads.length, cursor: new Headers(init?.headers).get('last-event-id') })
      return sent
    }
    const signal = init?.signal
    const get: Get = {
      source: false, state: 'pending', hasSignal: signal !== undefined && signal !== null,
      get aborted() {return signal?.aborted !== false},
    }
    const index = gets.push(get) - 1
    return sent.then(response => {
      get.state = 'received'
      const body = response.body
      if (body && response.url === target && !response.redirected && response.status === 200 && !response.bodyUsed) {
        // The login guard rewraps the body. Remember only the actual output of
        // its one pipe, not a header match or a second consumer of the input.
        const pipe = body.pipeThrough.bind(body)
        body.pipeThrough = function (pair, options) {
          Reflect.deleteProperty(body, 'pipeThrough')
          const output = pipe(pair, options)
          sources.set(output, index)
          return output
        }
        get.source = true
      }
      return response
    }, (error: unknown) => {
      get.state = 'rejected'
      throw error
    })
  }
  type BodyReader = { json: (this: Response) => ReturnType<Response['json']> }
  const body: BodyReader = Response.prototype
  const read = body.json
  body.json = function () {
    const index = this.body ? sources.get(this.body) : undefined
    const get = index === undefined ? undefined : gets[index]
    if (get) {
      get.source &&= get.state === 'received' && !this.url && this.status === 200 && !this.bodyUsed
      get.state = 'reading'
    }
    return read.call(this).then((value: SessionSnapshot | null) => {
      if (get) {
        valid &&= loggedIn()
        get.source &&= this.bodyUsed && get.state === 'reading'
        get.state = 'complete'
      }
      if (value && typeof value === 'object' && ('view' in value || ('session' in value && 'cursor' in value))) {
        const { session, view, cursor } = value
        const answer = view?.currentAnswer
        const linked = view?.messages?.filter(message => message.role === 'assistant' && message.bangentView?.version === 2 &&
          message.bangentView.id === answer?.id && message.bangentView.program === answer?.program)
        reads.push({
          session: session?.id, cursor, idle: view?.running === false, linked: linked?.length === 1,
          result: view?.resultId === undefined ? 'missing' : view.resultId === null ? 'null' : 'present',
          answer: structuredClone(answer), get: index ?? -1,
        })
      }
      return value
    }, (error: unknown) => {
      if (get) {get.state = 'rejected'}
      throw error
    })
  }
  window.idleReceipt = () => {
    const navigation = performance.getEntriesByType('navigation')[0]
    return {
      reload: 'type' in navigation && navigation.type === 'reload' && location.href === `${location.origin}/s/${id}`,
      login: loggedIn(), reads, gets, streams,
    }
  }
}

type Transfer = {
  kind: 'get' | 'stream'
  exact: boolean
  failed: boolean
  finished: boolean
  status?: number
  worker?: boolean
  cursor?: string
}

function flag(value: unknown) {
  return typeof value === 'boolean' ? value : 'unknown'
}

function failureCode(text: unknown) {
  switch (text) {
    case 'net::ERR_ABORTED': return 'aborted'
    case 'net::ERR_CONNECTION_RESET': return 'reset'
    case 'net::ERR_CONNECTION_CLOSED': return 'closed'
    case 'net::ERR_CONNECTION_REFUSED': return 'refused'
    case 'net::ERR_TIMED_OUT':
    case 'net::ERR_CONNECTION_TIMED_OUT': return 'timedOut'
    default: return 'other'
  }
}

type Wire = Transfer & {
  previousReady: boolean
  failure?: { canceled: ReturnType<typeof flag>; blocked: boolean; cors: boolean; error: ReturnType<typeof failureCode> }
}

function candidate(endpoint: URL, url: string, method: string): Transfer | undefined {
  const path = new URL(url).pathname
  const stream = /^\/api\/sessions\/[^/]+\/events$/.test(path)
  if (!stream && path !== endpoint.pathname && !(method === 'GET' && /^\/api\/sessions\/[^/]+$/.test(path))) {return}
  return {
    kind: stream ? 'stream' : 'get', failed: false, finished: false,
    exact: method === 'GET' && url === `${endpoint.href}${stream ? '/events' : ''}?compact=1&openui=2&collections=1`,
  }
}

// A reload reuses the frame and URL. Only Chromium's loader identifies the
// committed document; request IDs join lifecycle events within this session.
async function watchDocuments(page: Page, endpoint: URL, target: string) {
  const cdp = await page.context().newCDPSession(page)
  const root = async () => (await cdp.send('Page.getFrameTree')).frameTree.frame
  await cdp.send('Page.enable')
  const old = await root()
  requireIdle(old.id && old.loaderId && old.url === target && !old.unreachableUrl, 'visit.previous')
  const commits: Array<string> = []
  const requests = new Map<string, Wire & { loaderId: string; url: string }>()
  let navigation: { requestId: string; loaderId: string } | undefined
  let conflict = false
  cdp.on('Page.frameNavigated', ({ frame, type }) => {
    if (frame.parentId) {return}
    if (frame.id !== old.id || frame.url !== target || frame.unreachableUrl || type !== 'Navigation') {conflict = true}
    commits.push(frame.loaderId)
  })
  cdp.on('Network.requestWillBeSent', ({ requestId, frameId, loaderId, type, request, redirectResponse }) => {
    if (requests.has(requestId) || navigation?.requestId === requestId) {conflict = true; return}
    const item = candidate(endpoint, request.url, request.method)
    if (!item && type !== 'Document') {return}
    if (!requestId || !loaderId || frameId !== old.id || redirectResponse || request.urlFragment) {conflict = true}
    if (type === 'Document') {
      if (navigation || request.url !== target || request.method !== 'GET') {conflict = true}
      navigation = { requestId, loaderId }
    } else if (item) {
      const previous = [...requests.values()].filter(row => row.loaderId === loaderId).at(-1)
      item.exact &&= type === 'Fetch'
      const cursors = Object.entries(request.headers).filter(([name]) => name.toLowerCase() === 'last-event-id')
      if (cursors.length === 1) {item.cursor = cursors[0][1]}
      const previousReady = !previous || (previous.kind === 'get' ? previous.status !== undefined : previous.finished)
      requests.set(requestId, { ...item, loaderId, url: request.url, previousReady })
    }
  })
  cdp.on('Network.responseReceived', ({ requestId, frameId, loaderId, type, response }) => {
    if (type === 'Document' || navigation?.requestId === requestId) {
      if (type !== 'Document' || !navigation || navigation.requestId !== requestId || frameId !== old.id ||
        navigation.loaderId !== loaderId || response.url !== target) {conflict = true}
      return
    }
    const item = requests.get(requestId)
    if (!item) {
      if (candidate(endpoint, response.url, 'GET')) {conflict = true}
      return
    }
    if (frameId !== old.id || loaderId !== item.loaderId || type !== 'Fetch' || response.url !== item.url ||
      item.status !== undefined || item.finished || item.failed) {conflict = true}
    item.status = response.status
    item.worker = response.fromServiceWorker
  })
  const end = (id: string, state: 'finished' | 'failed') => {
    if (id === navigation?.requestId && state === 'failed') {conflict = true}
    const item = requests.get(id)
    if (!item) {return}
    if (item.finished || item.failed) {conflict = true}
    item[state] = true
    return item
  }
  cdp.on('Network.loadingFinished', ({ requestId }) => end(requestId, 'finished'))
  cdp.on('Network.loadingFailed', event => {
    const item = end(event.requestId, 'failed')
    if (item?.kind !== 'get' || !item.exact) {return}
    try {
      const { canceled, blockedReason, corsErrorStatus, errorText } = event
      item.failure = {
        canceled: flag(canceled), error: failureCode(errorText),
        blocked: blockedReason !== undefined && blockedReason !== null,
        cors: corsErrorStatus !== undefined && corsErrorStatus !== null,
      }
    } catch { /* Keep the original failure even if its details are unavailable. */ }
  })
  await cdp.send('Network.enable')
  return {
    async active() {
      const frame = await root()
      requireIdle(frame.id === old.id && frame.loaderId === commits[0] && frame.url === target, 'visit.active')
    },
    current() {
      const [loader] = commits
      requireIdle(!conflict && commits.length === 1 && loader && loader !== old.loaderId && navigation?.loaderId === loader, 'visit.commit')
      const all = [...requests.values()]
      for (const entry of all) {
        requireIdle(entry.loaderId === loader || entry.loaderId === old.loaderId, 'visit.owner')
        if (entry.loaderId === old.loaderId) {requireIdle(entry.kind === 'get' && entry.exact, 'visit.old')}
      }
      return { all, wire: all.filter(entry => entry.loaderId === loader) }
    },
  }
}

// Playwright has no public loader ID. Cover the same GETs and terminal events,
// but never infer application consumption from either observer's terminal label.
function ended(item: Transfer) {
  return (item.finished === true && item.failed === false) || (item.finished === false && item.failed === true)
}

function outcomes(entries: Array<Transfer>) {
  return entries.flatMap(item => item.kind === 'get' ?
    [`${item.status}:${item.worker}:${ended(item)}`] : []).sort().join(',')
}

export function checkVisit(visit: { navigation: boolean; committed: boolean; first: boolean; held: boolean; resumed?: boolean }) {
  requireIdle(visit.navigation, 'visit.navigation')
  requireIdle(visit.committed, 'visit.commit')
  requireIdle(visit.first, 'follow.first')
  requireIdle(visit.held, 'follow.held')
  requireIdle(visit.resumed !== false, 'reconnect.stream')
}

function checkSnapshot(request: Wire) {
  requireIdle(request.status === 200, 'get.status')
  requireIdle(request.worker === false, 'get.source')
  requireIdle(ended(request), 'get.terminal')
}

function checkStream(request: Transfer, first: boolean, resumed: boolean) {
  if (!resumed) {
    requireIdle(!request.finished && !request.failed && request.status === undefined, 'follow.held')
  } else if (first) {
    requireIdle(request.finished && !request.failed && request.status === 200, 'reconnect.firstEnd')
  } else {
    requireIdle(!request.failed && !request.finished && (request.status === undefined || request.status === 200), 'reconnect.stream')
  }
}

function bounded(value: unknown, min = 0, max = 99) {
  if (typeof value !== 'number' || !Number.isInteger(value)) {return 'unknown'}
  return value < min || value > max ? 'overflow' : value
}

function retryFollowed(wire: Array<Wire>, receipt: Receipt, id: string) {
  const [first, retry, stream] = wire
  const get = receipt.gets[1]
  const read = receipt.reads[0]
  const follow = receipt.streams[0]
  return receipt.reload && receipt.login && wire.length === 3 && first.kind === 'get' && ended(first) &&
    retry.kind === 'get' && ended(retry) && retry.status === 200 && retry.worker === false &&
    stream.kind === 'stream' && stream.previousReady && !stream.failed && !stream.finished && stream.status === undefined &&
    receipt.gets.length === 2 && get.source && get.hasSignal && !get.aborted && get.state === 'complete' &&
    receipt.reads.length === 1 && read.get === 1 && read.session === id &&
    receipt.streams.length === 1 && follow.after === 1 && typeof read.cursor === 'string' && !!parseCursor(read.cursor) &&
    read.cursor === follow.cursor && read.cursor === stream.cursor
}

function reportTerminal(wire: Array<Wire>, receipt: Receipt, changed: boolean, resumed: boolean, pwFailed: number, id: string) {
  const { failure, status, worker } = wire[resumed ? 2 : 0]
  let failed = 0, finished = 0, pending = 0
  for (const item of wire) {
    if (item.kind !== 'get') {continue}
    if (item.failed) {failed++}
    else if (item.finished) {finished++}
    else {pending++}
  }
  const gets = failed + finished + pending
  let withSignal = 0, withoutSignal = 0, abortedSignals = 0, activeSignals = 0
  for (const get of receipt.gets) {
    if (get.hasSignal === false) {withoutSignal++}
    if (get.hasSignal !== true) {continue}
    withSignal++
    if (get.aborted === true) {abortedSignals++}
    if (get.aborted === false) {activeSignals++}
  }
  // Only a unique candidate permits attribution. A later successful read can start the held stream.
  const only = gets === 1 && receipt.gets.length === 1 ? receipt.gets[0] : undefined
  const before = receipt.streams[0]?.after
  const read = receipt.reads.length === 1 && receipt.reads[0].get === 0 ? receipt.reads[0].cursor : undefined
  const stream = receipt.streams.length === 1 ? receipt.streams[0]?.cursor : undefined
  const cursorEqual = only && before === 1 && typeof read === 'string' && read && typeof stream === 'string' && stream
    ? read === stream : 'unknown'
  const phase = receipt.gets[resumed ? 1 : 0]
  const line = `idle:get.terminal ${JSON.stringify({
    branch: changed ? 'superseded' : 'current', held: !resumed,
    status: status === undefined ? null : bounded(status, 100, 599), sw: flag(worker),
    canceled: failure?.canceled ?? 'unknown', blocked: failure?.blocked ?? 'unknown', cors: failure?.cors ?? 'unknown',
    error: failure?.error ?? 'unknown', pwFailed: bounded(pwFailed), login: flag(receipt.login),
    rejected: phase ? phase.state === 'rejected' : 'unknown',
    retryFollowed: !resumed && phase?.state === 'rejected' ? flag(retryFollowed(wire, receipt, id)) : 'unknown',
    gets: bounded(gets), failed: bounded(failed), finished: bounded(finished), pending: bounded(pending),
    fetches: bounded(receipt.gets.length), reads: bounded(receipt.reads.length), streams: bounded(receipt.streams.length),
    before: bounded(before), withSignal: bounded(withSignal), withoutSignal: bounded(withoutSignal),
    abortedSignals: bounded(abortedSignals), activeSignals: bounded(activeSignals), hasSignal: flag(only?.hasSignal),
    signalAborted: only?.hasSignal === true ? flag(only.aborted) : 'unknown', cursorEqual,
  })}\n`
  if (line.length <= 768) {writeSync(2, line)}
}

export function checkSequence(wire: Array<Wire>, resumed: boolean) {
  const count = resumed ? 4 : 2
  requireIdle(wire.length === count, resumed ? 'reconnect.count' : 'visit.count')
  for (const [index, request] of wire.entries()) {
    requireIdle(request.kind === (index % 2 ? 'stream' : 'get') && request.exact, 'visit.order')
    if (request.kind === 'stream') {checkStream(request, index === 1, resumed)}
    else {checkSnapshot(request)}
    requireIdle(request.previousReady, index < 2 ? 'follow.order' : 'reconnect.order')
  }
}

export function checkRead(receipt: Receipt, wire: Array<Wire>, id: string, base: CurrentAnswer, changed?: boolean) {
  const n = changed === undefined ? 1 : 2
  requireIdle(receipt.reload === true, 'visit.reload')
  for (const get of receipt.gets) {requireIdle(get.state !== 'rejected', 'read.rejected')}
  requireIdle(receipt.login === true, 'read.login')
  requireIdle(receipt.gets.length === n && receipt.streams.length === n, 'read.count')
  requireIdle(receipt.reads.length === n, 'read.source')
  for (const [i, read] of receipt.reads.entries()) {
    const get = receipt.gets[i]
    const stream = receipt.streams[i]
    requireIdle(get.hasSignal === true && get.aborted === false, 'read.aborted')
    requireIdle(get.source === true && get.state === 'complete' && read.get === i, 'read.source')
    requireIdle(read.session === id, 'read.session')
    if (i === 0 || !changed) {
      requireIdle(read.result !== 'null', 'read.resultNull')
      requireIdle(read.result === 'missing', 'read.resultPresent')
    }
    const answer = read.answer
    requireIdle(read.idle === true && read.linked === true && answer && answer.id === base.id && answer.program === base.program, 'read.answer')
    const updated = i === 1 && changed
    requireIdle(typeof answer.revision === 'string' && answer.revision.trim() &&
      (updated ? answer.revision !== base.revision : answer.revision === base.revision), 'read.revision')
    const expected = updated ? base.values.map(field => field.name === 'time' ? { ...field, value: '10:30' } : field) : base.values
    requireIdle(JSON.stringify(answer.values) === JSON.stringify(expected), 'read.values')
    requireIdle(stream.after === i + 1, 'follow.order')
    requireIdle(typeof read.cursor === 'string' && !!parseCursor(read.cursor) && stream.cursor === read.cursor, 'follow.appCursor')
    const cursor = wire[2 * i + 1]?.cursor
    requireIdle(cursor, 'follow.missing')
    requireIdle(cursor === read.cursor, 'follow.wireCursor')
  }
}

export function checkFields(values: Array<string>, expected: string) {
  requireIdle(values.length === 3, 'base.controls')
  requireIdle(values[0] === expected, 'base.time')
  requireIdle(values[1] === '吃面' && values[2] === '游湖', 'base.remaining')
}

export function checkPreview(lines: Array<string>, removable: boolean, expected?: string) {
  requireIdle(lines.length === (expected ? 1 : 0) && removable === !!expected, 'stage.visible')
  if (expected) {requireIdle(lines[0] === `上午出发：${expected}`, 'stage.preview')}
}

type Post = { allowed: boolean; target: boolean; method: string; body: string | null }

export function checkPost(posts: Array<Post>, base: CurrentAnswer, changed: boolean) {
  requireIdle(posts.length === 1, 'post.count')
  const post = posts[0]
  requireIdle(post.allowed, 'post.window')
  requireIdle(post.target, 'post.target')
  requireIdle(post.method === 'POST', 'post.method')
  const body: unknown = JSON.parse(post.body ?? 'null')
  requireIdle(!!body && typeof body === 'object' && 'behavior' in body && body.behavior === 'answerEdit' &&
    'text' in body && body.text === '' && 'requestId' in body && typeof body.requestId === 'string' && !!body.requestId && 'answerEdit' in body, 'post.body')
  const edit = body.answerEdit
  requireIdle(!!edit && typeof edit === 'object' && 'id' in edit && edit.id === base.id, 'post.answer')
  requireIdle('revision' in edit && edit.revision === base.revision, 'post.revision')
  requireIdle('changes' in edit && Object.keys(edit).length === 3 &&
    JSON.stringify(edit.changes) === JSON.stringify([{ name: 'time', value: changed ? '10:30' : '11:00' }]), 'post.changes')
}

export async function preview(page: Page, time?: string, editing = false) {
  const composer = page.getByTestId('composer')
  const status = composer.getByRole('status')
  const lines = await status.allTextContents()
  const remove = composer.getByRole('button', { name: '移除修改', exact: true })
  checkPreview(lines, await remove.isVisible(), time)
  if (time) {requireIdle(await status.isVisible() && await remove.isEnabled(), 'stage.visible')}
  const add = page.getByRole('button', { name: '将修改带入消息' })
  requireIdle(await add.isEnabled() === editing, editing ? 'stage.enabled' : 'stage.duplicate')
}

export async function fields(page: Page, time = '09:00') {
  const form = page.getByTestId('openui').filter({ visible: true })
  if (time === '09:00') {await form.first().waitFor({ state: 'attached' })}
  requireIdle(await form.count() === 1, 'base.unique')
  const values = []
  for (const label of ['上午出发', '午餐', '下午']) {
    const input = form.getByLabel(label)
    requireIdle(await input.count() === 1, 'base.unique')
    requireIdle(await input.isVisible() && await input.isEditable(), 'base.editable')
    values.push(await input.inputValue())
  }
  checkFields(values, time)
  await preview(page, undefined, time !== '09:00')
}

// A committed transcript row can expose a missing request. Unlike the success
// assertion, this observer can finish cleanly when the request wins instead.
async function observeSubmission(sender: Page, ready: (delivered: boolean) => Promise<void>) {
  await sender.evaluate(async notify => {
    let reported: Promise<void> | undefined
    const check = () => {
      const next = document.querySelectorAll('[data-testid="user-message"]').item(1)
      if (next?.textContent?.trim() && next.checkVisibility({ visibilityProperty: true })) {reported ??= notify(true)}
    }
    const observer = new MutationObserver(check)
    observer.observe(document, { childList: true, subtree: true, characterData: true, attributes: true })
    try {
      check()
      if (!reported) {await notify(false)}
      if (reported) {await reported}
    } finally {
      observer.disconnect()
    }
  }, ready, { exposeFunctions: true })
}

export async function watchReload(page: Page, id: string, changed: boolean) {
  const endpoint = new URL(`/api/sessions/${id}`, page.url())
  const target = `${endpoint.origin}/s/${id}`
  const requests = new Map<NetworkRequest, Transfer>()
  const posts: Array<Post & { request: NetworkRequest }> = []
  const observed = Promise.withResolvers<void>()
  const accepted = Promise.withResolvers<boolean>()
  let sending: Page | undefined
  let leaked = false
  page.context().on('request', request => {
    const url = new URL(request.url())
    if (url.pathname.endsWith('/prompt')) {
      posts.push({
        allowed: request.frame() === sending?.mainFrame(), target: request.url() === `${endpoint.href}/prompt`,
        request, method: request.method(), body: request.postData(),
      })
      observed.resolve()
    }
    if (changed && url.pathname.startsWith('/api/') && /11(:|%3A)00/i.test(`${url.pathname}${url.search} ${request.postData() ?? ''}`)) {leaked = true}
  })
  page.context().on('response', response => {
    if (response.request() === posts[0]?.request) {accepted.resolve(response.ok())}
  })
  page.context().on('requestfailed', request => {
    if (request === posts[0]?.request) {accepted.resolve(false)}
  })
  await page.getByLabel('上午出发').fill('11:00')
  await fields(page, '11:00')
  await page.addInitScript(observeReload, { id, cookie: csrfCookie, csrf: csrfHeader, generation: loginGenerationHeader })
  const documents = await watchDocuments(page, endpoint, target)
  const navigations: Array<NetworkRequest> = []
  let committed = false
  page.on('framenavigated', frame => {
    if (frame === page.mainFrame() && frame.url() === target) {committed = true}
  })
  page.on('request', request => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {navigations.push(request)}
    const item = candidate(endpoint, request.url(), request.method())
    if (!item) {return}
    item.exact &&= request.frame() === page.mainFrame() && !request.redirectedFrom() && !requests.has(request)
    item.cursor = request.headers()['last-event-id']
    requests.set(request, item)
  })
  page.on('response', response => {
    const item = requests.get(response.request())
    if (item) {
      item.exact &&= item.status === undefined && !item.finished && !item.failed
      item.status = response.status()
      item.worker = response.fromServiceWorker()
    }
  })
  page.on('requestfailed', request => {
    const item = requests.get(request)
    if (item) {
      item.exact &&= !item.failed && !item.finished
      item.failed = true
    }
  })
  page.on('requestfinished', request => {
    const item = requests.get(request)
    if (item) {
      item.exact &&= !item.failed && !item.finished
      item.finished = true
    }
  })

  let verified = 0
  return (base?: CurrentAnswer) => {
    requireIdle(base?.id && base.revision && base.program, 'base.answer')
    requireIdle(base.values.map(item => item.name).join() === 'time,meal,plan', 'base.names')
    requireIdle(base.values.map(item => item.value).join() === '09:00,吃面,游湖', 'base.fixture')
    const held: Array<NetworkRequest> = []
    function observedWire(receipt?: Receipt, resumed = false) {
      const { all, wire } = documents.current()
      const attempts = [...requests.values()]
      requireIdle(all.length === attempts.length && all.every(item => item.exact) && attempts.every(item => item.exact) &&
        outcomes(all) === outcomes(attempts), 'visit.coverage')
      const phase = resumed ? 2 : 1
      if (receipt && verified < phase) {
        verified = phase
        try {
          const failed = (row: Transfer) => row.kind === 'get' && row.failed
          const pwFailed = attempts.filter(failed).length
          if (wire.slice(resumed ? 2 : 0).some(failed) || pwFailed !== all.filter(failed).length ||
            receipt.gets[phase - 1]?.state === 'rejected') {
            reportTerminal(wire, receipt, changed, resumed, pwFailed, id)
          }
        } catch { /* Diagnostic failures cannot change a verdict. */ }
      }
      return wire
    }
    const checkedWire = (resumed: boolean, receipt?: Receipt) => {
      const wire = observedWire(receipt, resumed)
      if (receipt) {checkRead(receipt, wire, id, base, resumed ? changed : undefined)}
      checkSequence(wire, resumed)
      for (const [request, item] of requests) {
        if (item.kind === 'stream') {checkStream(item, request === held[0], resumed)}
      }
    }
    return {
      hold(request: NetworkRequest) {held.push(request)},
      async verify(navigation: NetworkRequest | undefined, first: NetworkRequest, resumed?: NetworkRequest) {
        const receipt = await page.evaluate(() => window.idleReceipt())
        await documents.active()
        checkVisit({
          navigation: navigations.length === 1 && navigations[0] === navigation && navigation?.url() === target, committed,
          first: requests.get(first)?.kind === 'stream', held: held.length === 1 && held[0] === first,
          resumed: !resumed || (resumed !== first && requests.get(resumed)?.kind === 'stream'),
        })
        checkedWire(!!resumed, receipt)
        requireIdle(requests.get(first)?.cursor === receipt.reads[0].cursor, 'follow.wireCursor')
        if (resumed) {requireIdle(requests.get(resumed)?.cursor === receipt.reads[1].cursor, 'follow.wireCursor')}
        requireIdle(posts.length === (sending ? 1 : 0), 'post.count')
      },
      beforeSend(sender: Page) {
        requireIdle(navigations.length === 1 && !posts.length && (changed ? sender !== page : sender === page), 'post.window')
        checkedWire(!changed)
        sending = sender
      },
      async submitted(confirm: (timeout: number) => Promise<void>) {
        const deadline = performance.now() + 5000
        let expired = false
        const remaining = () => {
          const ms = Math.floor(deadline - performance.now())
          requireIdle(!expired && ms > 0, 'post.deadline')
          return ms
        }
        const finish = () => {
          expired = true
          observed.resolve()
          accepted.resolve(false)
        }
        const timer = setTimeout(finish, remaining())
        try {
          requireIdle(!!sending, 'post.window')
          if (!posts.length) {
            await observeSubmission(sending, delivered => {
              if (delivered) {observed.resolve()}
              return observed.promise
            })
          }
          remaining()
          checkPost(posts, base, changed)
          const ok = await accepted.promise
          remaining()
          requireIdle(ok, 'post.status')
          requireIdle(posts.length === 1, 'post.count')
          await confirm(remaining())
          remaining()
        } finally {
          clearTimeout(timer)
          finish()
        }
      },
      async done() {
        await documents.active()
        // Sending in this window can replace the resumed stream with a fresh snapshot.
        if (changed) {checkedWire(true)} else {observedWire()}
        checkPost(posts, base, changed)
        requireIdle(!leaked, 'post.local')
        requireIdle(page.url() === target && navigations.length === 1, 'visit.count')
      },
    }
  }
}

export async function checkCurrent(page: Page) {
  const stale = await page.getByText(/当前稿已更新/).isVisible()
  if (stale) {
    requireIdle(await page.getByTestId('send-button').isDisabled(), 'reconnect.staleEnabled')
    throw new Error('idle:reconnect.unexpectedStale')
  }
  await preview(page, '11:00')
}
