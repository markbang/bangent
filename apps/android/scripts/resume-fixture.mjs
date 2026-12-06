import { env, file, serve, write } from 'bun'
import { boot, cleanup, follow, put, settled, tempBase } from '../../../packages/server/test/helpers'

const scenarios = ['running', 'completed', 'waiting', 'lost']
const base = tempBase()
const gates = `${base}/gates`
env.R11_QA_GATE_DIR = gates
put(`${base}/agent/extensions/resume.js`, await file(`${import.meta.dir}/resume-extension.mjs`).text())
put(`${gates}/ready`, '')
const backend = await boot(base)
const sessions = new Map()
const events = []
const held = new Set()
let sequence = 0
let lostAckArmed = true

function log(kind, data = {}) {
  const event = { sequence: ++sequence, timeMs: Date.now(), kind, ...data }
  events.push(event)
  process.stdout.write(`${JSON.stringify(event)}\n`)
  return event
}

for (const scenario of scenarios) {
  const id = await backend.session()
  const title = `Resume ${scenario}`
  const seed = `Seed history ${scenario}`
  const { status } = await backend.call('PATCH', `/api/sessions/${id}`, { title })
  if (status !== 200) {throw new Error(`Could not name ${scenario} session: ${status}`)}
  // A new empty session is intentionally hidden from the normal Chats list. Seed through the real API,
  // but not through the device listener: no setup POST can consume the loss fault or inflate its count.
  const from = await backend.snapshot(id)
  const seeded = await backend.prompt(id, seed)
  if (seeded.status !== 200) {throw new Error(`Could not seed ${scenario} session: ${seeded.status}`)}
  await follow(backend, id, settled, { from })
  sessions.set(id, { id, scenario, title, seed, task: `Task ${scenario} [[bash: qa-${scenario}]]` })
  log('seed-ready', { scenario, id, title })
}

const bootstrapPaths = new Set(['/api/health', '/api/auth/state', '/api/auth/login', '/api/auth/me', '/api/sessions'])

function listen(port) {
  return serve({ hostname: '127.0.0.1', port, idleTimeout: 0, async fetch(request) {
    const path = new URL(request.url).pathname
    const [, id, action] = /^\/api\/sessions\/([^/]+)(?:\/(.*))?$/.exec(path) ?? []
    const session = sessions.get(id)
    if (!session) {
      if (!bootstrapPaths.has(path)) {return backend.api.fetch(request)}
      const fields = { method: request.method, path, stream: request.headers.get('accept')?.includes('text/event-stream') ?? false }
      const entry = log('bootstrap-request', fields)
      const response = await backend.api.fetch(request)
      log('bootstrap-response', { request: entry.sequence, ...fields, status: response.status })
      return response
    }
    const { scenario } = session
    if (request.method !== 'POST' || (action !== 'prompt' && !action?.startsWith('ui/'))) {
      if (request.method === 'GET' && (action === undefined || action === 'events')) {
        log(action === 'events' ? 'stream-request' : 'snapshot-request', { scenario, since: request.headers.get('last-event-id') })
      }
      return backend.api.fetch(request)
    }
    const post = log('post-received', { scenario, action })
    const body = await request.clone().json()
    log('post-body', { post: post.sequence, scenario, action, body })
    const response = await backend.api.fetch(request)
    const hold = lostAckArmed && scenario === 'lost' && action === 'prompt' && response.ok
    if (hold) {lostAckArmed = false}
    log('api-response', { post: post.sequence, scenario, action, status: response.status, withheld: hold })
    if (hold) {
      // No status line, headers or body leave the adapter until after its sockets are destroyed.
      await new Promise((resolve) => {held.add(resolve)})
      log('no-response-handoff', { post: post.sequence, scenario })
      return new Response(null, { status: 503 }) // Unreachable over the wire: this listener has stopped.
    }
    return response
  } })
}

let plane = listen(0)
const port = plane.port
const control = serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
  const [, operation, arg] = new URL(request.url).pathname.split('/')
  if (request.method === 'GET' && operation === 'state') {
    const session = [...sessions.values()].find(({ scenario }) => scenario === arg)
    if (!session) {return Response.json({ sessions: [...sessions.values()], events })}
    const { cursor, view } = await backend.snapshot(session.id)
    return Response.json({
      timeMs: Date.now(), ...session, cursor, running: view.running, dialogs: view.dialogs,
      messages: view.messages.filter((message) => message.role !== 'system'), streaming: view.streaming, tools: view.tools,
      promptReceipts: view.promptReceipts,
      reachedGate: await file(`${gates}/${arg}.entered`).exists(),
      events: events.filter((event) => event.scenario === arg || !event.scenario),
    })
  }
  if (request.method !== 'POST') {return new Response(null, { status: 404 })}
  if (operation === 'cut' && plane) {
    log('cut-started', { withheld: held.size })
    const stopped = plane.stop(true)
    plane = undefined
    await stopped
    for (const release of held) {release()}
    held.clear()
    return Response.json(log('cut-complete'))
  }
  if (operation === 'restore' && !plane) {
    plane = listen(port)
    return Response.json(log('listener-restored'))
  }
  if (operation === 'release' && scenarios.includes(arg) && arg !== 'waiting') {
    await write(`${gates}/${arg}`, '')
    return Response.json(log('tool-released', { scenario: arg }))
  }
  return new Response(null, { status: 409 })
} })
process.stdout.write(`${JSON.stringify({ control: control.url.origin, port })}\n`)

async function shutdown() {
  for (const scenario of scenarios) {await write(`${gates}/${scenario}`, '')}
  for (const release of held) {release()}
  await Promise.all([control.stop(true), plane?.stop(true)])
  await backend.close()
  cleanup()
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    void shutdown()
  })
}
