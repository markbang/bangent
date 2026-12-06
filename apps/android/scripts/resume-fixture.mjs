import { env, file, serve, write } from 'bun'
import { boot, cleanup, put, tempBase } from '../../../packages/server/test/helpers'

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

for (const scenario of scenarios) {
  const id = await backend.session()
  const title = `Resume ${scenario}`
  const { status } = await backend.call('PATCH', `/api/sessions/${id}`, { title })
  if (status !== 200) {throw new Error(`Could not name ${scenario} session: ${status}`)}
  sessions.set(id, { id, scenario, title, task: `Task ${scenario} [[bash: qa-${scenario}]]` })
}

function log(kind, data = {}) {
  const event = { sequence: ++sequence, timeMs: Date.now(), kind, ...data }
  events.push(event)
  process.stdout.write(`${JSON.stringify(event)}\n`)
  return event
}

function listen(port) {
  return serve({ hostname: '127.0.0.1', port, idleTimeout: 0, async fetch(request) {
    const path = new URL(request.url).pathname
    const [, id, action] = /^\/api\/sessions\/([^/]+)(?:\/(.*))?$/.exec(path) ?? []
    const session = sessions.get(id)
    if (!session) {return backend.api.fetch(request)}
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
