import { writeSync } from 'node:fs'
import { parseCursor } from '@bangent/protocol'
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
  bytes: number
  metadata: string
}

type Receipt = {
  reload: boolean
  reads: Array<Read>
  gets: Array<{ metadata: string; aborted: boolean; hasSignal: boolean }>
  streams: Array<{ after: number; cursor: string | null }>
  sizes: Array<number>
}

declare global {
  interface Window { idleReceipt: () => Receipt }
}

// The login guard rewraps the body (and loses response.url). Observe the SDK's own
// parse once. Match it to the document's fetch and resource, not a second body read.
function observeReload(id: string) {
  if (top !== window || location.href !== `${location.origin}/s/${id}`) {return}
  const url = `${location.origin}/api/sessions/${id}`
  const query = '?compact=1&openui=2'
  const gets: Receipt['gets'] = []
  const streams: Receipt['streams'] = []
  const reads: Array<Read> = []
  const names = ['content-type', 'content-length', 'cache-control']
  const metadata = (response: Response) => [response.status, ...names.map(name => response.headers.get(name))].join('|')
  const browser: Window = window
  const send = browser.fetch.bind(browser)
  browser.fetch = function (input, init) {
    const target = new URL(typeof input === 'object' && 'url' in input ? input.url : String(input), location.href).href
    if (target === `${url}/events${query}`) {
      streams.push({ after: reads.length, cursor: new Headers(init?.headers).get('last-event-id') })
    }
    const sent = send(input, init)
    if (target !== url + query) {return sent}
    const signal = init?.signal
    const get = {
      metadata: '', hasSignal: signal !== undefined && signal !== null,
      get aborted() {return signal?.aborted !== false},
    }
    gets.push(get)
    return sent.then(response => {
      if (response.url === target && !response.redirected) {get.metadata = metadata(response)}
      return response
    })
  }
  type BodyReader = { json: (this: Response) => ReturnType<Response['json']> }
  const body: BodyReader = Response.prototype
  const read = body.json
  body.json = function () {
    const headers = gets.length === reads.length + 1 && gets.at(-1)?.metadata && !this.url ? metadata(this) : ''
    return read.call(this).then((value: SessionSnapshot | null) => {
      if (value && typeof value === 'object' && ('view' in value || ('session' in value && 'cursor' in value))) {
        const { session, view, cursor } = value
        const answer = view?.currentAnswer
        const linked = view?.messages?.filter(message => message.role === 'assistant' && message.bangentView?.version === 2 &&
          message.bangentView.id === answer?.id && message.bangentView.program === answer?.program)
        reads.push({
          session: session?.id, cursor, idle: view?.running === false, linked: linked?.length === 1,
          result: view?.resultId === undefined ? 'missing' : view.resultId === null ? 'null' : 'present',
          answer: structuredClone(answer), metadata: headers, bytes: new TextEncoder().encode(JSON.stringify(value)).length,
        })
      }
      return value
    })
  }
  window.idleReceipt = () => {
    const navigation = performance.getEntriesByType('navigation')[0]
    const sizes = performance.getEntriesByName(url + query, 'resource').flatMap(entry =>
      'decodedBodySize' in entry && typeof entry.decodedBodySize === 'number' ? [entry.decodedBodySize] : [])
    return {
      reload: 'type' in navigation && navigation.type === 'reload' && location.href === `${location.origin}/s/${id}`,
      reads, gets, streams, sizes,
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
  previousFinished: boolean
  failure?: { canceled: ReturnType<typeof flag>; blocked: boolean; cors: boolean; error: ReturnType<typeof failureCode> }
}

function candidate(endpoint: URL, url: string, method: string): Transfer | undefined {
  const path = new URL(url).pathname
  const stream = /^\/api\/sessions\/[^/]+\/events$/.test(path)
  if (!stream && path !== endpoint.pathname && !(method === 'GET' && /^\/api\/sessions\/[^/]+$/.test(path))) {return}
  return {
    kind: stream ? 'stream' : 'get', failed: false, finished: false,
    exact: method === 'GET' && url === `${endpoint.href}${stream ? '/events' : ''}?compact=1&openui=2`,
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
      requests.set(requestId, { ...item, loaderId, url: request.url, previousFinished: previous?.finished ?? true })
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

// Playwright has no public loader ID. Compare the complete bag of GET outcomes
// for coverage, never pair Playwright requests to Chromium rows by position.
function outcomes(entries: Array<Transfer>) {
  return entries.flatMap(item => item.kind === 'get' ?
    [`${item.status}:${item.worker}:${item.finished}:${item.failed}`] : []).sort().join(',')
}

export function checkVisit(visit: { navigation: boolean; committed: boolean; first: boolean; held: boolean; resumed?: boolean }) {
  requireIdle(visit.navigation, 'visit.navigation')
  requireIdle(visit.committed, 'visit.commit')
  requireIdle(visit.first, 'follow.first')
  requireIdle(visit.held, 'follow.held')
  requireIdle(visit.resumed !== false, 'reconnect.stream')
}

function checkSnapshot(request: Wire) {
  requireIdle(!request.failed, 'get.failed')
  requireIdle(request.status === 200, 'get.status')
  requireIdle(request.worker === false, 'get.source')
  requireIdle(request.finished, 'get.finished')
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

function reportFailure(wire: Array<Wire>, receipt: Receipt, changed: boolean) {
  const { failure, status, worker } = wire[0]
  if (!failure) {return}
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
  const read = receipt.reads.length === 1 ? receipt.reads[0]?.cursor : undefined
  const stream = receipt.streams.length === 1 ? receipt.streams[0]?.cursor : undefined
  const cursorEqual = only && before === 1 && typeof read === 'string' && read && typeof stream === 'string' && stream
    ? read === stream : 'unknown'
  const line = `idle:get.failed ${JSON.stringify({
    branch: changed ? 'superseded' : 'current', held: true,
    status: status === undefined ? null : bounded(status, 100, 599), sw: flag(worker),
    canceled: failure.canceled, blocked: failure.blocked, cors: failure.cors, error: failure.error,
    gets: bounded(gets), failed: bounded(failed), finished: bounded(finished), pending: bounded(pending),
    fetches: bounded(receipt.gets.length), reads: bounded(receipt.reads.length), streams: bounded(receipt.streams.length),
    before: bounded(before), withSignal: bounded(withSignal), withoutSignal: bounded(withoutSignal),
    abortedSignals: bounded(abortedSignals), activeSignals: bounded(activeSignals), hasSignal: flag(only?.hasSignal),
    signalAborted: only?.hasSignal === true ? flag(only.aborted) : 'unknown', cursorEqual,
  })}\n`
  if (line.length <= 768) {writeSync(2, line)}
}

export function checkSequence(wire: Array<Wire>, resumed: boolean, onFailure?: () => void) {
  const first = wire[0]
  if (first?.kind === 'get' && first.exact) {
    try {checkSnapshot(first)} catch (error) {
      try {
        if (error instanceof Error && error.message === 'idle:get.failed') {onFailure?.()}
      } catch { /* Diagnostics must not replace the assertion. */ }
      throw error
    }
  }
  const count = resumed ? 4 : 2
  requireIdle(wire.length === count, resumed ? 'reconnect.count' : 'visit.count')
  for (const [index, request] of wire.entries()) {
    requireIdle(request.kind === (index % 2 ? 'stream' : 'get') && request.exact, 'visit.order')
    if (request.kind === 'stream') {checkStream(request, index === 1, resumed)}
    else if (index !== 0) {checkSnapshot(request)}
    requireIdle(request.previousFinished, index < 2 ? 'follow.order' : 'reconnect.order')
  }
}

export function checkRead(receipt: Receipt, wire: Array<Wire>, id: string, base: CurrentAnswer, changed?: boolean) {
  const n = changed === undefined ? 1 : 2
  requireIdle(receipt.reload, 'visit.reload')
  requireIdle(receipt.gets.length === n && receipt.streams.length === n && receipt.sizes.length === n, 'read.count')
  requireIdle(receipt.reads.length === n, 'read.source')
  for (const [i, read] of receipt.reads.entries()) {
    const get = receipt.gets[i]
    const stream = receipt.streams[i]
    requireIdle(!get.aborted, 'read.aborted')
    requireIdle(read.metadata && read.metadata === get.metadata, 'read.source')
    requireIdle(read.session === id, 'read.session')
    if (i === 0) {
      requireIdle(read.result !== 'null', 'read.resultNull')
      requireIdle(read.result === 'missing', 'read.resultPresent')
    }
    requireIdle(read.bytes > 0 && receipt.sizes[i] === read.bytes, 'read.source')
    const answer = read.answer
    requireIdle(read.idle && read.linked && answer && answer.id === base.id && answer.program === base.program, 'read.answer')
    const updated = i === 1 && changed
    requireIdle(answer.revision && (updated ? answer.revision !== base.revision : answer.revision === base.revision), 'read.revision')
    const expected = updated ? base.values.map(field => field.name === 'time' ? { ...field, value: '10:30' } : field) : base.values
    requireIdle(JSON.stringify(answer.values) === JSON.stringify(expected), 'read.values')
    requireIdle(stream.after === i + 1, 'follow.order')
    requireIdle(!!read.cursor && !!parseCursor(read.cursor) && stream.cursor === read.cursor, 'follow.appCursor')
    const cursor = wire[2 * i + 1].cursor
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
  await page.addInitScript(observeReload, id)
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
    if (item) {item.failed = true}
  })
  page.on('requestfinished', request => {
    const item = requests.get(request)
    if (item) {item.finished = true}
  })

  let verified = false
  return (base?: CurrentAnswer) => {
    requireIdle(base?.id && base.revision && base.program, 'base.answer')
    requireIdle(base.values.map(item => item.name).join() === 'time,meal,plan', 'base.names')
    requireIdle(base.values.map(item => item.value).join() === '09:00,吃面,游湖', 'base.fixture')
    const held: Array<NetworkRequest> = []
    function observedWire() {
      const { all, wire } = documents.current()
      const attempts = [...requests.values()]
      requireIdle(all.length === attempts.length && all.every(item => item.exact) && attempts.every(item => item.exact) &&
        outcomes(all) === outcomes(attempts), 'visit.coverage')
      return wire
    }
    function checkedWire(resumed: boolean, initial?: Receipt) {
      const wire = observedWire()
      checkSequence(wire, resumed, initial ? () => reportFailure(wire, initial, changed) : undefined)
      for (const [request, item] of requests) {
        if (item.kind === 'stream') {checkStream(item, request === held[0], resumed)}
      }
      return wire
    }
    return {
      hold(request: NetworkRequest) {held.push(request)},
      async verify(navigation: NetworkRequest | undefined, first: NetworkRequest, resumed?: NetworkRequest) {
        const initial = !verified && !resumed
        verified = true
        const receipt = await page.evaluate(() => window.idleReceipt())
        await documents.active()
        checkVisit({
          navigation: navigations.length === 1 && navigations[0] === navigation && navigation?.url() === target, committed,
          first: requests.get(first)?.kind === 'stream', held: held.length === 1 && held[0] === first,
          resumed: !resumed || (resumed !== first && requests.get(resumed)?.kind === 'stream'),
        })
        const wire = checkedWire(!!resumed, initial ? receipt : undefined)
        checkRead(receipt, wire, id, base, resumed ? changed : undefined)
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
