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
  origin: number
  reads: Array<Read>
  gets: Array<{ metadata: string; aborted: boolean }>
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
    const get = { metadata: '', get aborted() {return signal?.aborted !== false} }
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
      origin: performance.timeOrigin, reads, gets, streams, sizes,
    }
  }
}

type Wire = {
  kind: 'get' | 'stream'
  exact: boolean
  failed: boolean
  finished: boolean
  previousFinished: boolean
  status?: number
  worker?: boolean
  cursor?: string
}

export function checkVisit(visit: { navigation: boolean; committed: boolean; first: boolean; held: boolean; resumed?: boolean }) {
  requireIdle(visit.navigation, 'visit.navigation')
  requireIdle(visit.committed, 'visit.commit')
  requireIdle(visit.first, 'follow.first')
  requireIdle(visit.held, 'follow.held')
  requireIdle(visit.resumed !== false, 'reconnect.stream')
}

export function checkSequence(wire: Array<Wire>, resumed: boolean) {
  const count = resumed ? 4 : 2
  requireIdle(wire.length === count, resumed ? 'reconnect.count' : 'visit.count')
  for (const [index, request] of wire.entries()) {
    requireIdle(request.kind === (index % 2 ? 'stream' : 'get') && request.exact, 'visit.order')
    if (request.kind === 'get') {
      requireIdle(!request.failed, 'get.failed')
      requireIdle(request.status === 200, 'get.status')
      requireIdle(request.worker === false, 'get.source')
      requireIdle(request.finished, 'get.finished')
    } else if (index === 1 && resumed) {
      requireIdle(request.finished && !request.failed, 'reconnect.firstEnd')
    }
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
  const wire: Array<Wire> = []
  const requests: Array<NetworkRequest> = []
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
  const navigations: Array<NetworkRequest> = []
  let committed = false
  let old = false
  page.on('framenavigated', frame => {
    if (frame === page.mainFrame() && navigations.length === 1 && frame.url() === `${endpoint.origin}/s/${id}`) {committed = true}
  })
  page.on('request', request => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {navigations.push(request)}
    const path = new URL(request.url()).pathname
    const snapshot = request.method() === 'GET' && /^\/api\/sessions\/[^/]+$/.test(path)
    if (!snapshot && path !== endpoint.pathname && path !== `${endpoint.pathname}/events`) {return}
    if (!committed) {old = true}
    const stream = path.endsWith('/events')
    const item: Wire = {
      kind: stream ? 'stream' : 'get', finished: false, failed: false,
      exact: request.method() === 'GET' && request.frame() === page.mainFrame() && !request.redirectedFrom() &&
        request.url() === `${endpoint.href}${stream ? '/events' : ''}?compact=1&openui=2`,
      cursor: request.headers()['last-event-id'], previousFinished: wire.at(-1)?.finished ?? true,
    }
    requests.push(request)
    wire.push(item)
  })
  page.on('response', response => {
    const item = wire[requests.indexOf(response.request())]
    if (item) {
      item.status = response.status()
      item.worker = response.fromServiceWorker()
    }
  })
  page.on('requestfailed', request => {
    const item = wire[requests.indexOf(request)]
    if (item) {item.failed = true}
  })
  page.on('requestfinished', request => {
    const item = wire[requests.indexOf(request)]
    if (item) {item.finished = true}
  })

  return (base?: CurrentAnswer) => {
    requireIdle(base?.id && base.revision && base.program, 'base.answer')
    requireIdle(base.values.map(item => item.name).join() === 'time,meal,plan', 'base.names')
    requireIdle(base.values.map(item => item.value).join() === '09:00,吃面,游湖', 'base.fixture')
    let held: NetworkRequest | undefined
    let origin: number | undefined
    return {
      hold(request: NetworkRequest) {held = request},
      async verify(navigation: NetworkRequest | undefined, first: NetworkRequest, resumed?: NetworkRequest) {
        const receipt = await page.evaluate(() => window.idleReceipt())
        origin ??= receipt.origin
        requireIdle(Number.isFinite(origin) && origin === receipt.origin, 'visit.active')
        checkSequence(wire, !!resumed)
        checkVisit({
          navigation: navigations.length === 1 && navigations[0] === navigation, committed: committed && !old,
          first: first === requests[1], held: held === first,
          resumed: !resumed || resumed === requests[3],
        })
        checkRead(receipt, wire, id, base, resumed ? changed : undefined)
        requireIdle(posts.length === (sending ? 1 : 0), 'post.count')
      },
      beforeSend(sender: Page) {
        requireIdle(!posts.length && (changed ? sender !== page : sender === page), 'post.window')
        requireIdle(wire.length === (changed ? 2 : 4), 'visit.count')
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
        requireIdle(origin === await page.evaluate(() => performance.timeOrigin), 'visit.active')
        checkPost(posts, base, changed)
        requireIdle(!leaked, 'post.local')
        requireIdle(page.url() === `${endpoint.origin}/s/${id}` && navigations.length === 1 && (!changed || wire.length === 4), 'visit.count')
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
