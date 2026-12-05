import { env, serve } from 'bun'

// Loopback-only synthetic Android QA server; runs outside the app so force-stop retains server state.
const owner = 'reading-fixture@example.test'
const password = 'round-nine-fixture-only'
const user = { email: owner }
const token = crypto.randomUUID()
const csrf = crypto.randomUUID()
const rows = Array.from({ length: 96 }, (_, n) => ({
  role: 'user', content: n === 2 ? 'needle in an old saved message' :
    `Saved ${n}\nViewport fixture line\nMore lines for a measurable row`,
}))
const sessions = [
  { id: 'thread', title: 'Reading Alpha', project: '.', hasMessages: true, updatedAt: 2 },
  { id: 'short', title: 'Reading Beta', project: '.', hasMessages: true, updatedAt: 1 },
]
const messages = { thread: rows, short: [{ role: 'user', content: 'Short independent chat' }] }
const enc = new TextEncoder()
const feeds = new Map([['thread', new Set()], ['short', new Set()], ['list', new Set()]])
const drafts = new Map()
const requests = []
const auth = { login: 0, me: 0 }
const snapshots = { thread: 0, short: 0 }
const delivered = []
let serial = 0
let revision = 'hist-a'
let host = 'host-a'
const json = (value, status = 200, headers) => Response.json(value, { status, headers })
const failure = (code, status) => json({ error: { code } }, status)
const cursor = () => `${host}:${serial}`
const before = (n) => n > 0 ? `${revision}:${n}` : null
const authorized = req => req.headers.get('cookie')?.split(/;\s*/).includes(`bangent_session=${token}`)
function broadcast(id, record) {
  serial++
  let listeners = 0
  for (const ctl of feeds.get(id)) {
    try {
      ctl.enqueue(enc.encode(`id: ${cursor()}\ndata: ${JSON.stringify(record)}\n\n`))
      listeners++
    } catch {
      feeds.get(id).delete(ctl)
    }
  }
  delivered.push({ cursor: cursor(), type: record.type, listeners })
}
function sse(id, req) {
  const current = feeds.get(id)
  let ctl
  const forget = () => {
    if (ctl) { current.delete(ctl) }
  }
  const stream = new ReadableStream({
    start(controller) {
      ctl = controller
      current.add(ctl)
      const since = req.headers.get('last-event-id')
      const changed = id !== 'list' && since && since !== cursor()
      ctl.enqueue(enc.encode(changed ? 'data: {"type":"bangent_reset"}\n\n' : ': fixture ready\n\n'))
      req.signal.addEventListener('abort', forget, { once: true })
    },
    cancel: forget,
  })
  return new Response(stream, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' } })
}
const server = serve({
  hostname: '127.0.0.1', port: Number(env.PORT ?? 3209), idleTimeout: 0,
  async fetch(req) {
    const { pathname, searchParams } = new URL(req.url)
    if (pathname === '/api/health') { return json({ ok: true }) }
    if (pathname === '/api/auth/state') { return json({ setupRequired: false }) }
    if (pathname === '/api/auth/login' && req.method === 'POST') {
      const form = await req.json()
      if (form.email !== owner || form.password !== password) { return failure('invalid-credentials', 401) }
      auth.login++
      const headers = new Headers()
      headers.append('set-cookie', `bangent_session=${token}; Path=/; HttpOnly; Max-Age=3600`)
      headers.append('set-cookie', `bangent_csrf=${csrf}; Path=/; Max-Age=3600`)
      return json({ user }, 200, headers)
    }
    if (pathname === '/qa/state' && req.method === 'GET') {
      return json({ host, revision, rows: rows.length, auth, snapshots, threadStreams: feeds.get('thread').size, delivered, requests })
    }
    if (pathname === '/qa/append' && req.method === 'POST') {
      const text = `SSE append ${rows.length}`
      const message = { role: 'user', content: text }
      rows.push(message)
      broadcast('thread', { type: 'message_end', message })
      return json({ text, cursor: cursor() })
    }
    if (pathname === '/qa/revision' && req.method === 'POST') {
      revision = `hist-r${serial + 1}`
      if (searchParams.has('host')) { host = `host-r${serial + 1}` }
      broadcast('thread', { type: 'bangent_reset' })
      return json({ host, revision })
    }
    if (!authorized(req)) { return failure('unauthorized', 401) }
    if ((req.method === 'POST' || req.method === 'PUT') && req.headers.get('x-csrf-token') !== csrf) {
      return failure('csrf', 403)
    }
    if (pathname === '/api/auth/me') {
      auth.me++
      return json({ user })
    }
    if (pathname === '/api/projects') { return json({ projects: [] }) }
    if (pathname === '/api/sessions') {
      if (req.headers.get('accept') === 'text/event-stream') { return sse('list', req) }
      return json({ sessions, counts: { all: 2 }, nextCursor: null, archivedCount: 0 })
    }
    const match = /^\/api\/sessions\/(thread|short)(?:\/(\w+))?$/.exec(pathname)
    if (!match) { return failure('not-found', 404) }
    const [, id, action] = match
    const saved = messages[id]
    if (!action) {
      snapshots[id]++
      const base = Math.max(0, saved.length - 24)
      return json({ session: sessions.find(session => session.id === id), draft: drafts.get(id) ?? '',
        view: { host: { status: 'running' }, messages: saved.slice(base) }, cursor: cursor(),
        history: { before: before(base) }, traceEpoch: revision })
    }
    if (action === 'events') { return sse(id, req) }
    if (action === 'draft' && req.method === 'PUT') { drafts.set(id, (await req.json()).draft); return json({ ok: true }) }
    if (action === 'stats' || action === 'choices') { return json({}) }
    if (action === 'search') {
      const { query } = await req.json()
      const hits = id === 'thread' && query === 'needle' ? [{ messageIndex: 2, contentIndex: 0, before: before(3),
        matchIndex: 0, offset: 0, length: 6, field: 'text' }] : []
      return json({ hits, next: null, traceEpoch: revision })
    }
    if (action === 'history') {
      const previous = searchParams.get('before')
      const epoch = searchParams.get('traceEpoch')
      const trace = searchParams.get('trace')
      requests.push({ id, before: previous, epoch, trace })
      const match = /^([\w-]+):(\d+)$/.exec(previous ?? '')
      const end = Number(match?.[2] ?? 0)
      if (epoch !== revision || match?.[1] !== revision || end <= 0 || end > saved.length || trace !== 'summary') {
        return failure('stale-cursor', 409)
      }
      const base = Math.max(0, end - 24)
      return json({ before: before(base), messages: saved.slice(base, end) })
    }
    return failure('not-found', 404)
  },
})
process.stdout.write(`Round 9 reading fixture at ${server.url.origin} (synthetic data only)\n`)
