import type { Page, Request } from '@playwright/test'
import type { Change } from './browser-actions'
import { object, Rejected, requireThat } from './text'

export const marker = /[⟪⟫]|bangent_reply|<\/?(?:tool_call|function_call|tool_use)\b|\[\[project_default:|## (?:User Profile|What's in Memory)\b/i
export const program = /openui-live|\broot\s*=\s*(?:Col|Row|Grid|Card|Tabs)\s*\(|\bReplace\s*\(|(?:^|\s)\$\w+\s*=|\b\w+\s*=\s*(?:Input|TextArea|Checkbox|Collection|Slider|Chart|Table|Text|Title)\s*\(/im

const markAsset = (url: URL) => !url.search && (url.pathname === '/mark.svg' || url.pathname === '/mark-dark.svg')

function allowedRead(url: URL) {
  const { pathname, search } = url
  if (markAsset(url)) {return true}
  if (!pathname.startsWith('/api/')) {return !search && /^\/(?:s\/[\w-]+|assets\/[\w./-]+|favicon(?:-\d+)?\.(?:svg|png)|apple-touch-icon.png|manifest.webmanifest)?$/.test(pathname)}
  if (pathname === '/api/sessions') {return [...url.searchParams].every(([key, value]) =>
    (key === 'limit' && /^\d+$/.test(value)) || (key === 'scope' && ['all', '.'].includes(value)) || (key === 'archived' && value === '1'))}
  if (/^\/api\/sessions\/[\w-]+(?:\/events)?$/.test(pathname)) {return !search || search === '?compact=1&openui=2&collections=1'}
  if (pathname === '/api/workbench') {return !search || search === '?project=.'}
  return !search && /^\/api\/(?:auth\/(?:state|me)|settings|config|projects|sessions\/[\w-]+\/(?:choices|models|commands|stats|follow-ups)|projects\/[\w.-]+\/(?:default-count|memory))$/.test(pathname)
}

const uuid = (value: unknown) => typeof value === 'string' && /^[a-f\d-]{36}$/.test(value)

type Dispatch = { text: string; change?: Change }
function matches(request: Request, expected: Dispatch) {
  const body: unknown = request.postDataJSON()
  if (!object(body) || !uuid(body.requestId) || body.text !== expected.text || !Array.isArray(body.attachments) || body.attachments.length ||
    !Object.keys(body).every(k => ['text', 'timeZone', 'behavior', 'requestId', 'answerEdit', 'draftBase', 'attachments'].includes(k))) {return false}
  if (!expected.change) {return body.behavior === undefined && body.answerEdit === undefined && body.draftBase === undefined}
  const edit = body.answerEdit
  if (body.behavior !== 'answerEdit' || !object(edit) || !Array.isArray(edit.changes) || edit.changes.length !== 1) {return false}
  const [item] = edit.changes
  return object(item) && Bun.deepEquals(item.value, expected.change.value)
}

// Read the page's existing fetch stream. No second subscriber, interception or replacement of fetch/Response.
async function observeEvents(page: Page, event: (data: unknown) => void, fail: (category: string) => void, mark: (type: string) => void) {
  const cdp = await page.context().newCDPSession(page)
  const streams = new Map<string, (chunk: string) => void>()
  cdp.on('Network.loadingFailed', ({ requestId, canceled }) => {
    if (streams.has(requestId)) {mark(canceled ? 'events-canceled' : 'events-failed')}
  })
  cdp.on('Network.responseReceived', ({ requestId, response }) => {
    const url = new URL(response.url)
    if (!/^\/api\/sessions\/[^/]+\/events$/.test(url.pathname)) {return}
    if (response.status !== 200 || response.mimeType !== 'text/event-stream') {fail('events-response'); return}
    mark('events-response')
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let buffer = ''
    const consume = (chunk: string) => {
      try {
        buffer += decoder.decode(Buffer.from(chunk, 'base64'), { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''
        for (const line of lines) {
          if (line.startsWith('data:')) {event(JSON.parse(line.slice(5)))}
        }
      } catch (error) {fail(Rejected.reason(error, 'event-format'))}
    }
    const queue: Array<string> = []
    streams.set(requestId, data => queue.push(data))
    void cdp.send('Network.streamResourceContent', { requestId }).then(({ bufferedData }) => {
      consume(bufferedData)
      for (const chunk of queue) {consume(chunk)}
      streams.set(requestId, consume)
    }).catch(() => fail('stream-observation'))
  })
  cdp.on('Network.dataReceived', ({ requestId, data }) => {if (data) {streams.get(requestId)?.(data)}})
  await cdp.send('Network.enable')
}

export function projectionOf(message: unknown) {
  if (!object(message)) {return 'unknown'}
  const view = message.bangentView
  if (message.interactiveUnavailable === true && view === undefined) {return 'unavailable'}
  return !message.interactiveUnavailable && object(view) && view.version === 2 && typeof view.program === 'string' && view.program
    ? 'view-v2' : 'unknown'
}

export async function observe(page: Page, code: boolean) {
  const stats = { prompts: 0, settled: 0, toolEvents: 0, unexpected: 0, leaks: 0, reads: 0, drafts: 0, acks: 0, creates: 0, fileChecks: 0 }
  let local = false
  const timeline: Array<{ at: number; type: string; chars?: number; turn?: number; projection?: string; pageControls?: number }> = []
  let failure = ''
  let pending: Dispatch | undefined
  let draft = ''
  let running = false, answer = false, deltas = 0, visible = ''
  let settled = Promise.withResolvers<void>()
  const fail = (reason: string) => {
    failure ||= reason
    settled.resolve()
  }
  const check = () => requireThat(!failure, failure)
  const mark = (type: string, chars?: number) => timeline.push({ at: Date.now(), type, chars })
  const reject = () => {stats.unexpected++; fail('unexpected-request')}
  function request(req: Request) {
    const url = new URL(req.url())
    const path = url.pathname
    if (req.method() === 'GET' && allowedRead(url)) {
      if (local && !(path === '/api/sessions' && url.search === '?limit=1') && !path.startsWith('/assets/') && !markAsset(url)) {return reject()}
      if (/^\/api\/sessions\/[\w-]+$/.test(path)) {mark('snapshot')}
      stats.reads++
      return
    }
    if (req.method() === 'GET' || url.search) {return reject()}
    if (req.method() === 'POST' && /^\/api\/sessions\/[^/]+\/prompt$/.test(path)) {
      stats.prompts++
      mark('prompt')
      if (!pending || !matches(req, pending)) {return reject()}
      pending = undefined
      return
    }
    const body: unknown = req.postDataJSON()
    if (!object(body)) {return reject()}
    if (path === '/api/sessions' && req.method() === 'POST' && pending && !stats.creates && !Object.keys(body).length) {stats.creates++; return}
    if (!/^\/api\/sessions\/[^/]+\/(?:draft|result\/ack|memory-check|files\/check)$/.test(path) || Object.keys(body).length !== 1) {return reject()}
    // The Markdown reader looks up possible relative file references, including decimal numbers.
    if (!local && req.method() === 'POST' && path.endsWith('/files/check') && Array.isArray(body.paths) &&
      body.paths.every(p => typeof p === 'string' && !/\.html?$/i.test(p))) {stats.fileChecks++; return}
    if (req.method() === 'PUT' && path.endsWith('/draft') && (body.draft === '' || body.draft === draft)) {stats.drafts++; return}
    if (req.method() === 'POST' && path.endsWith('/result/ack') && uuid(body.resultId)) {stats.acks++; return}
    if (req.method() === 'POST' && path.endsWith('/memory-check') && uuid(body.check ?? body.confirm)) {return}
    reject()
  }
  page.on('request', req => {try {request(req)} catch {reject()}})
  page.on('pageerror', () => fail('page-error'))
  await observeEvents(page, record => {
    requireThat(object(record) && typeof record.type === 'string', 'event')
    const { type, assistantMessageEvent: update, message } = record
    if (/^(?:tool_execution_|bash_execution_|bangent_bash)/.test(type) || (object(update) && String(update.type).startsWith('toolcall_')) ||
      (object(message) && (message.role === 'toolResult' || message.role === 'bashExecution' ||
        (Array.isArray(message.content) && message.content.some(p => object(p) && p.type === 'toolCall'))))) {
      stats.toolEvents++
      fail('tool-event')
    }
    if (/^(?:auto_retry_|bangent_reset|bangent_error|extension_error)/.test(type) || record.willRetry) {fail('agent-disruption')}
    if (type === 'agent_start') {mark('start')}
    if (type === 'message_update' && object(update) && (update.type === 'text_delta' || update.type === 'text_end')) {
      const chunk = update.type === 'text_delta' ? update.delta : update.content
      requireThat(running && typeof chunk === 'string', 'delta-order')
      if (update.type === 'text_delta') {visible += chunk; deltas++} else {visible = chunk}
      mark(update.type, chunk.length)
      if (marker.test(visible) || (!code && program.test(visible))) {stats.leaks++; fail('stream-protocol')}
    }
    if (type === 'message_end' && object(message) && message.role === 'assistant') {
      requireThat(running && !answer && message.stopReason === 'stop' && !message.errorMessage, 'assistant-end')
      answer = true
      timeline.push({ at: Date.now(), type: 'assistant', turn: stats.prompts, projection: projectionOf(message) })
    }
    if (type === 'agent_settled') {
      stats.settled++
      mark('settled')
      requireThat(running && answer && deltas > 0 && !record.aborted && stats.settled === stats.prompts, 'incomplete-stream')
      running = false
      settled.resolve()
    }
  }, fail, mark)
  return {
    stats, timeline, check,
    local() {local = true; draft = ''},
    history() {local = false},
    compose(value: string) {draft = value},
    expect(dispatch: Dispatch) {
      check()
      requireThat(!running && !pending, 'busy')
      settled = Promise.withResolvers<void>()
      running = true
      answer = false
      deltas = 0
      visible = ''
      pending = dispatch
      local = false
    },
    async wait() {
      const timeout = AbortSignal.timeout(330_000)
      const current = settled
      timeout.addEventListener('abort', () => current.resolve(), { once: true })
      await current.promise
      check()
      requireThat(!running && !pending, 'settle-timeout')
    },
  }
}
