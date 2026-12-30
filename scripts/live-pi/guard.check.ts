import type { Page } from '@playwright/test'
import { withGuard } from './guard'

// Opt in explicitly from an empty per-run HOME, not from bun test or the Web suite.
if (!import.meta.main || process.env.CI || process.env.BANGENT_GUARD_CHECK !== 'offline') {throw new Error('offline only')}

let connections = 0
let bytes = 0
const sink = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: {
  open() { connections++ },
  data(socket, data) { bytes += data.byteLength; socket.end() },
} })
const forbidden = `http://127.0.0.1:${sink.port}`
let redirected = 0
let registrations = 0
let stream: ReadableStreamDefaultController<Uint8Array> | undefined
const event = (text: string) => new TextEncoder().encode(`data: ${text}\n\n`)
const events = '/api/sessions/test/events?compact=1&openui=2&collections=1'
const snapshot = '/api/sessions/test?compact=1&openui=2&collections=1'
const stats = '/api/sessions/test/stats'
const submit = '/api/sessions/test/prompt'
const receipt = 'data: {"disposition":"started"}\n\n'
const end = 'data: {"status":"unavailable"}\n\n'
const replies = {
  queued: receipt + end, early: receipt,
  complete: receipt + end, split: receipt + end, finished: receipt + end, session: receipt + end,
  anonymous: receipt + end, redirect: receipt + end, method: receipt + end, action: receipt + end, status: receipt + end,
  partial: receipt + end.slice(0, -1), altered: receipt + end.replace('unavailable', 'unavailablE'), extra: receipt + end + 'x',
  missing: end, open: receipt + 'data: {"status":"empty"}\n\n',
}
let tail: ReadableStreamDefaultController<Uint8Array> | undefined
const historyClosed = new Set<string>()
const unloaded = Promise.withResolvers<void>()
const web = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(request) {
  const { pathname, origin } = new URL(request.url)
  switch (pathname) {
    case '/start': return Response.redirect(`${origin}/`, 302)
    case '/hop': return Response.redirect(`${origin}/leave`, 307)
    case '/leave': redirected++; return Response.redirect(`${forbidden}/wrong`, 302)
    case '/sw.js': registrations++; return new Response('', { headers: { 'content-type': 'text/javascript' } })
    case '/bounce': return Response.redirect(`${origin}${events}`, 302)
    case '/forward': return Response.redirect(`${origin}${stats}`, 302)
    case stats:
      if (request.headers.has('x-partial')) {
        return new Response(new ReadableStream<Uint8Array>({ start(controller) {controller.enqueue(new TextEncoder().encode('{'))} }),
          { headers: { 'content-type': 'application/json' } })
      }
      return Response.json({ total: 1 })
    case '/api/sessions/other/stats': return Response.json({ total: 1 })
    case '/post': return Response.redirect(`${origin}${submit}`, 307)
    case '/external': return Response.redirect(`${forbidden}${submit}`, 307)
    case '/rest':
      tail?.enqueue(new TextEncoder().encode(end))
      return new Response('ok')
    case '/api/sessions/test/memory-check':
    case submit: {
      const mode = request.headers.get('x-fixture')
      const frames = Object.entries(replies).find(([key]) => key === mode)?.[1]
      if (!frames) {return new Response('ok')}
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(mode === 'split' ? receipt : frames))
          if (mode === 'split') {tail = controller}
          if (mode === 'finished') {controller.close()}
        },
      }), { status: mode === 'status' ? 201 : 200, headers: { 'content-type': 'text/event-stream' } })
    }
    case '/api/sessions/test': return new Response('ok')
    case '/api/sessions':
    case '/api/sessions/test/events':
    case '/api/sessions/other/events':
    case '/events': {
      request.signal.addEventListener('abort', () => {
        historyClosed.add(pathname)
        if (historyClosed.has('/api/sessions') && historyClosed.has('/api/sessions/test/events')) {unloaded.resolve()}
      }, { once: true })
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) { stream = controller; controller.enqueue(event('one')) },
        cancel() { stream = undefined },
      }), { headers: { 'content-type': 'text/event-stream' } })
    }
    case '/next': {
      if (request.method !== 'POST') {return new Response(null, { status: 405 })}
      stream?.enqueue(event('two'))
      return new Response('ok')
    }
    case '/s/test': return new Response('<!doctype html><link rel="icon" href="data:,"><input>', { headers: { 'content-type': 'text/html' } })
    case '/': return new Response('<!doctype html><title>offline</title><input>', { headers: { 'content-type': 'text/html' } })
    default: return new Response(null, { status: 404 })
  }
} })
process.env.BANGENT_BASE_URL = web.url.origin

function evidence(name: string, result: string) {
  process.stdout.write(`${JSON.stringify({ name, result, connections, bytes, redirected, registrations })}\n`)
  if (connections || bytes || registrations) {throw new Error('unexpected traffic')}
}

async function blocked<T>(name: string, expected: string, attempt: (page: Page) => Promise<T>, visit = true) {
  let outcome = 'accepted'
  try {
    await withGuard(async ({ newPage, baseURL }) => {
      const page = await newPage()
      if (visit) {await page.goto(baseURL)}
      // Swallow the browser-level failure. The case itself must still fail.
      await attempt(page).catch(() => {})
    })
  } catch (error) {
    outcome = error instanceof Error && /^guard:[a-z-]+$/.test(error.message) ? error.message : 'unexpected'
  }
  evidence(name, outcome)
  if (outcome !== `guard:${expected}`) {throw new Error(`wrong denial: ${name}`)}
}

async function cancellation(path: string, action: 'edit' | 'history' | 'unknown' | 'no-snapshot', expected: string) {
  let result = 'accepted', retired = 0, stale = 0, canceled = 0
  const cancellationSeen = action === 'history' ? unloaded : Promise.withResolvers<void>()
  const deadline = AbortSignal.timeout(10_000)
  const timeout = () => cancellationSeen.reject(new Error('no cancellation'))
  try {
    await withGuard(async ({ newPage, check, transition }) => {
      const page = await newPage()
      await page.goto('/s/test')
      await page.evaluate(async ({ target, session }) => {
        const controller = new AbortController()
        const read = async (url: string) => {
          const reply = await fetch(url, { signal: controller.signal })
          const data = await reply.body?.getReader().read()
          if (new TextDecoder().decode(data?.value) !== 'data: one\n\n') {throw new Error('missing stream')}
        }
        await read(target)
        if (target === '/api/sessions') {await read(session)}
        document.querySelector('input')?.addEventListener('click', () => controller.abort(), { once: true })
      }, { target: path, session: events })
      const trigger = async () => {
        if (action === 'history') {await page.reload()}
        else {
          if (action !== 'unknown') {await page.evaluate(() => fetch('/api/sessions/test/prompt', { method: 'POST' }))}
          await page.locator('input').click()
          if (action !== 'no-snapshot') {await page.evaluate(target => fetch(target), snapshot)}
        }
        deadline.throwIfAborted()
        deadline.addEventListener('abort', timeout, { once: true })
        try {await cancellationSeen.promise} finally {deadline.removeEventListener('abort', timeout)}
      }
      if (action === 'unknown') {await trigger()}
      else {await transition(page, action === 'history' ? 'history' : 'edit', trigger)}
      check()
    }, {}, entry => {
      process.stdout.write(`${JSON.stringify(entry)}\n`)
      if (entry.type === 'guard-rejected' && entry.error === 'invalid-id') {stale++}
      if (entry.type === 'guard-cancel' && entry.error === 'aborted') {canceled++}
      if (action !== 'history' && canceled === 1) {cancellationSeen.resolve()}
      if (entry.type === 'guard-retired') {retired++}
    })
  } catch (error) {
    result = error instanceof Error && error.message === 'guard:interception' ? error.message : 'unexpected'
  }
  evidence(`cancel:${path}:${action}`, result)
  const exact = action === 'history' ? retired === 2 && historyClosed.size === 2 : retired === 1 && canceled === 1
  if (result !== expected || (result === 'accepted' ? !exact || stale > retired : retired !== 0)) {
    throw new Error('wrong cancellation')
  }
}

type Fault = 'abort' | 'request' | 'failed' | 'delivered' | 'late' | 'navigated'

// Order real browser events around one continue. Neither CDP replies nor lifecycle events are mocked.
async function interruptedRead(path: string, method: string, expected: string, fault: Fault = 'abort') {
  const paused = Promise.withResolvers<void>(), ended = Promise.withResolvers<void>()
  const cancel = fault !== 'delivered' && fault !== 'failed'
  const status = fault === 'request' ? undefined : 200
  let net = '', interception = '', delivered = false, aborted = false, stale = 0, retired = 0, result = 'accepted'
  try {
    await withGuard(async ({ context, newPage }) => {
      const connect = context.newCDPSession.bind(context)
      context.newCDPSession = async page => {
        const client = await connect(page)
        client.on('Fetch.requestPaused', entry => {
          if (!net && entry.resourceType === 'XHR' && entry.responseStatusCode === status && entry.networkId) {
            net = entry.networkId
            interception = entry.requestId
          }
        })
        client.on('Network.responseReceived', e => {
          if (e.requestId !== net) {return}
          delivered = true
          if (fault === 'late') {paused.resolve()}
        })
        client.on('Network.loadingFinished', e => {if (e.requestId === net) {ended.resolve()}})
        client.on('Network.loadingFailed', e => {
          if (e.requestId !== net) {return}
          aborted = e.canceled === true && e.errorText === 'net::ERR_ABORTED'
          ended.resolve()
        })
        const send = client.send.bind(client)
        client.send = async (command, params) => {
          if (command === 'Fetch.continueRequest' && params && 'requestId' in params && params.requestId === interception) {
            // Intentionally consume the interception in the failure and post-delivery controls.
            if (fault === 'failed') {await send('Fetch.failRequest', { requestId: interception, errorReason: 'Failed' })}
            if (fault === 'delivered' || fault === 'late') {await send(command, params)}
            if (fault !== 'late') {paused.resolve()}
            await ended.promise
            process.stdout.write(`${JSON.stringify({ type: 'test-ended', aborted, delivered })}\n`)
          }
          return send(command, params)
        }
        return client
      }
      const page = await newPage()
      await page.goto('/s/test')
      const reading = page.evaluate(async ({ path, method, fault }) => {
        const controller = new AbortController()
        document.querySelector('input')?.addEventListener('click', () => {
          if (fault === 'navigated') {history.pushState(null, '', '/s/other')}
          controller.abort()
        }, { once: true })
        const headers = fault === 'late' ? { 'x-partial': '1' } : undefined
        try {
          await (await fetch(path, { method, signal: controller.signal, headers })).text()
          return false
        } catch (error) {return error instanceof DOMException && error.name === 'AbortError'}
      }, { path, method, fault })
      await paused.promise
      if (cancel) {await page.locator('input').click()}
      if (expected === 'accepted') {
        if (!await reading || delivered) {throw new Error('not aborted before receipt')}
        const replacement = await page.evaluate(async url => (await fetch(url)).text(), stats)
        if (replacement !== '{"total":1}') {throw new Error('missing replacement')}
      } else {await reading}
    }, {}, entry => {
      process.stdout.write(`${JSON.stringify(entry)}\n`)
      if (entry.type === 'guard-retired' && entry.proof === 'aborted-before-receipt') {retired++}
      if (entry.type === 'guard-rejected' && entry.error === 'invalid-id' && entry.status === status && entry.allowed) {stale++}
    })
  } catch (error) {
    result = error instanceof Error && error.message === 'guard:interception' ? error.message : 'unexpected'
  }
  evidence(`xhr:${method}:${path}:${fault}`, result)
  if (result !== expected || delivered !== (fault === 'delivered' || fault === 'late') || aborted !== cancel ||
    stale !== 1 || retired !== Number(expected === 'accepted')) {throw new Error('wrong xhr cancellation')}
}

// Keep the socket open after the last frame so the real reader, not server EOF, ends the request.
async function shortPrompt(mode: keyof typeof replies, expected: 'accepted' | 'guard:interception') {
  const ended = Promise.withResolvers<void>()
  let result = 'accepted', canceled = 0, retired = 0, finished = 0, denied = 0, delivered = 0
  let net = 0, interception = 0, exact = true, proofs = 0
  const queued = mode === 'queued' || mode === 'early'
  let subscribed = false, ordered = false, partial = false
  try {
    await withGuard(async ({ newPage, context }) => {
      // Put one real renderer round trip ahead of subscription, not ahead of Fetch.
      if (queued) {
        const connect = context.newCDPSession.bind(context)
        context.newCDPSession = async page => {
          const client = await connect(page)
          const send = client.send.bind(client)
          let request = '', paused = ''
          client.on('Fetch.requestPaused', entry => {
            if (entry.request.method === 'POST' && entry.responseStatusCode === 200 && entry.networkId) {
              request = entry.networkId
              paused = entry.requestId
            }
          })
          client.send = async (command, params) => {
            if (params && 'requestId' in params) {
              if (command === 'Network.streamResourceContent' && params.requestId === request) {
                await send('Page.getFrameTree')
                const result = await send(command, params)
                subscribed = true
                return result
              }
              if (command === 'Fetch.continueRequest' && params.requestId === paused) {
                ordered = subscribed
                paused = ''
              }
            }
            return send(command, params)
          }
          return client
        }
      }
      const page = await newPage()
      await page.goto('/s/test')
      await page.evaluate(async ({ submit, frames, mode, receipt }) => {
        history.replaceState(null, '', '/')
        const path = mode === 'redirect' ? '/post' : mode === 'action' ? '/api/sessions/test/memory-check' : submit
        const headers = new Headers({ accept: 'text/event-stream', 'x-bangent-memory-project': '.',
          'content-type': 'application/json', 'x-fixture': mode })
        if (mode !== 'anonymous') {headers.set('x-bangent-memory-page', crypto.randomUUID())}
        const reply = await fetch(path, { method: mode === 'method' ? 'GET' : 'POST', headers,
          body: mode === 'method' ? undefined : JSON.stringify({ requestId: crypto.randomUUID(), text: 'test' }) })
        const reader = reply.body?.pipeThrough(new TextDecoderStream()).getReader()
        if (!reader) {throw new Error('missing reader')}
        let text = ''
        while (text.length < frames.length) {
          const part = await reader.read()
          if (part.done) {throw new Error('unexpected EOF')}
          text += part.value
          if (mode === 'split' && text === receipt) {await fetch('/rest')}
        }
        if (text !== frames) {throw new Error('wrong receipt')}
        history.pushState(null, '', mode === 'session' ? '/s/other' : '/s/test')
        if (mode === 'finished') {
          if (!(await reader.read()).done) {throw new Error('missing EOF')}
        } else {await reader.cancel()}
      }, { submit, frames: replies[mode], mode, receipt })
      await ended.promise
      await page.evaluate(async url => (await fetch(url)).text(), snapshot)
    }, {}, entry => {
      process.stdout.write(`${JSON.stringify(entry)}\n`)
      if (entry.type === 'guard-submission') {net = entry.net}
      if (entry.type === 'guard-sse') {interception = entry.fetch ?? 0}
      if (entry.type === 'guard-finished') {finished++; ended.resolve()}
      if (entry.type === 'guard-cancel' && entry.error === 'aborted') {canceled++; ended.resolve()}
      if (entry.type === 'guard-denied') {denied++}
      if (entry.type === 'guard-delivered') {
        delivered++
        partial = entry.net === net && entry.fetch === interception && entry.bytes === receipt.length && !entry.proof
      }
      if (entry.type === 'guard-retired') {retired++}
      if (entry.proof === 'started-and-unavailable') {
        proofs++
        exact &&= !!net && !!interception && net === entry.net && interception === entry.fetch && entry.kind === 'prompt' &&
          (entry.type === 'guard-retired' || (entry.type === 'guard-delivered' && entry.bytes === receipt.length + end.length))
      }
    })
  } catch (error) {
    result = error instanceof Error && error.message === 'guard:interception' ? error.message : 'unexpected'
  }
  evidence(`prompt:${mode}`, result)
  const eof = mode === 'finished'
  const proven = net && interception && exact && proofs === 1 + retired && delivered >= (mode === 'split' ? 2 : 1) &&
    finished === Number(eof) && retired === Number(!eof) && canceled === retired && !denied
  if (result !== expected || (result === 'accepted' ? !proven : retired || !(canceled || denied))) {throw new Error('wrong prompt cancellation')}
  if (queued && !ordered) {throw new Error('unobserved response release')}
  if (mode === 'early' && (!partial || proofs || canceled !== 1)) {throw new Error('missing incomplete-stream denial')}
}

try {
  if (!sink.port || !web.port || sink.port === web.port) {throw new Error('test listeners')}
  await shortPrompt('queued', 'accepted')
  await shortPrompt('early', 'guard:interception')
  for (const mode of ['complete', 'split', 'finished'] as const) {await shortPrompt(mode, 'accepted')}
  for (const mode of ['session', 'anonymous', 'redirect', 'method', 'action', 'status', 'partial', 'altered', 'extra', 'missing', 'open'] as const) {
    await shortPrompt(mode, 'guard:interception')
  }
  await blocked('redirect-post', 'redirect', page => page.evaluate(() => fetch('/external', { method: 'POST' })))
  await interruptedRead(stats, 'GET', 'accepted')
  await interruptedRead(stats, 'GET', 'guard:interception', 'request')
  await interruptedRead(stats, 'GET', 'guard:interception', 'failed')
  await interruptedRead(stats, 'GET', 'guard:interception', 'delivered')
  await interruptedRead(stats, 'GET', 'guard:interception', 'late')
  await interruptedRead(stats, 'GET', 'guard:interception', 'navigated')
  await interruptedRead(stats, 'POST', 'guard:interception')
  await interruptedRead('/api/sessions/test/prompt', 'POST', 'guard:interception')
  await interruptedRead('/api/sessions/other/stats', 'GET', 'guard:interception')
  await interruptedRead('/forward', 'GET', 'guard:interception')
  await cancellation('/api/sessions', 'history', 'accepted')
  await cancellation(events, 'edit', 'accepted')
  await cancellation(events, 'unknown', 'guard:interception')
  await cancellation(events, 'no-snapshot', 'guard:interception')
  await cancellation(events.replace('test', 'other'), 'edit', 'guard:interception')
  await cancellation('/events', 'edit', 'guard:interception')
  await cancellation('/bounce', 'edit', 'guard:interception')
  await withGuard(async ({ newPage, baseURL, check, context }) => {
    const request = await context.request.get(`${baseURL}/start`, { maxRedirects: 0 })
    if (request.status() !== 302) {throw new Error('direct setup transport')}
    const page = await newPage()
    await page.goto(`${baseURL}/start`)
    await page.locator('input').fill('local')
    const ok = await page.evaluate(async () => {
      if (localStorage.length || sessionStorage.length || document.cookie || Reflect.has(navigator, 'serviceWorker')) {return false}
      if (navigator.constructor !== Navigator || !navigator.userAgent || document.querySelector('input')?.value !== 'local') {return false}
      if (!navigator.maxTouchPoints || !matchMedia('(prefers-color-scheme: dark)').matches) {return false}
      return new Promise<boolean>(resolve => {
        const source = new EventSource('/events')
        const chunks: Array<string> = []
        source.onerror = () => resolve(false)
        source.onmessage = message => {
          chunks.push(String(message.data))
          if (chunks.length === 1) {void fetch('/next', { method: 'POST' })}
          else {resolve(source.readyState === EventSource.OPEN && chunks.join() === 'one,two')}
        }
      })
    })
    if (!ok || !stream) {throw new Error('open event stream')}
    check()
  }, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: 'dark' })
  evidence('clean+same-origin+redirect+touch+SSE-open', 'pass')
  await blocked('first-navigation', 'http', page => page.goto(forbidden), false)
  await blocked('direct', 'http', page => page.evaluate(url => fetch(url), forbidden))
  await blocked('preflight', 'http', page => page.evaluate(url => fetch(url, { method: 'PUT' }), forbidden))
  await blocked('redirect-fetch', 'redirect', page => page.evaluate(() => fetch('/hop')))
  await blocked('redirect-navigation', 'redirect', page => page.goto('/hop'))
  if (redirected !== 2) {throw new Error('missing redirect')}
  await blocked('WS', 'websocket', page => page.evaluate(url => new Promise<void>(resolve => {
    const socket = new WebSocket(url.replace('http:', 'ws:'))
    socket.onopen = socket.onclose = () => resolve()
  }), forbidden))
  await blocked('SW-same', 'service-worker', page => page.evaluate(() => navigator.serviceWorker.register('/sw.js')))
  await blocked('SW-cross', 'service-worker', page => page.evaluate(url => navigator.serviceWorker.register(url), `${forbidden}/sw.js`))
  await blocked('worker', 'worker-or-transport', page => page.evaluate(url => { new Worker(url) }, forbidden))
} finally {
  await web.stop(true)
  sink.stop(true)
}
