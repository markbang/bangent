import { CryptoHasher, env, serve } from 'bun'

// Loopback-only synthetic Android QA server; runs outside the app so force-stop retains server state.
const owner = 'reading-fixture@example.test'
const password = 'round-nine-fixture-only'
const user = { email: owner }
const token = crypto.randomUUID()
const csrf = crypto.randomUUID()
const upgrade = env.UPGRADE_QA === '1'
const sharing = !upgrade && env.SHARE_QA === '1'
const upgradeControl = env.UPGRADE_QA_CONTROL
const upgradeDraft = 'Upgrade QA unsent draft'
if (upgrade && !/^[a-f0-9]{32}$/.test(upgradeControl ?? '')) {
  throw new Error('Upgrade fixture requires a disposable host control value')
}
const markers = ['QA-FIRST-雪', 'QA-MIDDLE-Δ', 'QA-TAIL-✓']
const rows = Array.from({ length: 96 }, (_, n) => ({
  role: 'user', content: n === 2 ? 'needle in an old saved message' :
    `Saved ${n}\nViewport fixture line\nMore lines for a measurable row`,
}))
let expectedShare
if (sharing) {
  rows[0].content += `\n\n${markers[0]}`
  rows[47].content += `\n\n${markers[1]}`
  rows[95].content += ` ${markers[2]}`
  for (let n = 4; n < 36; n++) {
    rows[n].content += `\n\n\`\`\`text\n${String(n).padStart(2, '0').repeat(23_000)}\n\`\`\``
  }
  const redacted = 'QA_API_KEY=[redacted]\nFixture URL: [redacted-url]\nFixture path: [redacted-path]'
  const expected = '# Reading Alpha\n' + rows.map(({ content }, n) =>
    `\n## You\n\n${content}${n === 30 ? `\n\n${redacted}` : ''}\n`).join('')
  expectedShare = { bytes: new TextEncoder().encode(expected).length,
    sha256: new CryptoHasher('sha256').update(expected).digest('hex'), markers }
  rows[30].content += '\n\nQA_API_KEY=not-a-real-credential-ab1234\nFixture URL: http://10.88.77.66:9999/qa-private\nFixture path: /home/qa-private/synthetic.txt'
}
const sessions = [
  { id: 'thread', title: 'Reading Alpha', project: '.', hasMessages: true, updatedAt: 2 },
  { id: 'short', title: 'Reading Beta', project: '.', hasMessages: true, updatedAt: 1 },
]
const messages = { thread: rows, short: [{ role: 'user', content: 'Short independent chat' }] }
const enc = new TextEncoder()
const feeds = new Map([['thread', new Set()], ['short', new Set()], ['list', new Set()]])
const drafts = new Map()
const originalRows = rows.length
let upgradeDraftWrites = 0
let upgradeDraftReads = 0
let upgradePromptAttempts = 0
let upgradeBlockedWrites = 0
let upgradePhase = 'retaining'
let upgradeAccepted = null
let upgradeRejection = null
const requests = []
const auth = { login: 0, me: 0 }
const snapshots = { thread: 0, short: 0 }
const delivered = []
const exportReads = []
let threadSince = null
let shareLimit = false
let serial = 0
let revision = 'hist-a'
let host = 'host-a'
const json = (value, status = 200, headers) => Response.json(value, { status, headers })
const failure = (code, status) => json({ error: { code } }, status)
const cursor = () => `${host}:${serial}`
const before = (n, epoch = revision) => n > 0 ? `${epoch}:${n}` : null
function exportPage(saved, end) {
  const hasLimitRow = shareLimit && saved === rows && end === 48
  if (hasLimitRow) {
    // One oversized older message is legal as the only row in a bounded compact page.
    return { base: 47, messages: [{ role: 'user', content: 'x'.repeat(9 * 1024 * 1024) }] }
  }
  let base = end
  let bytes = 0
  while (base > Math.max(0, end - 24)) {
    const size = enc.encode(JSON.stringify(saved[base - 1])).length
    if (bytes && bytes + size > 300_000) { break }
    base--
    bytes += size
  }
  return { base, messages: saved.slice(base, end) }
}
function exportResponse(id, boundary, value) {
  const body = enc.encode(JSON.stringify(value))
  exportReads.push({ id, before: boundary, bytes: body.length })
  return new Response(body, { headers: { 'content-type': 'application/json' } })
}
const hasCookie = (req, name, value) => req.headers.get('cookie')?.split(/;\s*/).includes(`${name}=${value}`)
const authorized = req => hasCookie(req, 'bangent_session', token)
const digest = text => new CryptoHasher('sha256').update(text).digest('hex')
const digestJson = value => digest(JSON.stringify(value))
function upgradeState() {
  return { phase: upgradePhase, host, revision, draftSha256: digest(drafts.get('thread') ?? ''),
    draftWrites: upgradeDraftWrites, syncedDraftReads: upgradeDraftReads, promptAttempts: upgradePromptAttempts,
    blockedWrites: upgradeBlockedWrites,
    transcript: { sessions: sessions.map(({ id }) => id), threadRows: rows.length,
      savedPrefixSha256: digestJson(rows.slice(0, originalRows)), shortRows: messages.short.length,
      shortSha256: digestJson(messages.short), added: rows.slice(originalRows).map(({ role, content }) => ({
        role, textSha256: digest(role === 'assistant' ? content[0].text : content),
      })) }, accepted: upgradeAccepted, rejection: upgradeRejection }
}
function rejectUpgrade(code, status) {
  upgradeRejection = code
  return failure(code, status)
}
async function upgradePrompt(req, id) {
  if (!hasCookie(req, 'bangent_csrf', csrf)) { return rejectUpgrade('csrf', 403) }
  if (upgradePhase === 'retaining') { return rejectUpgrade('upgrade-not-sealed', 409) }
  if (id !== 'thread') { return rejectUpgrade('wrong-upgrade-thread', 409) }
  if (upgradeAccepted) { return rejectUpgrade('duplicate-upgrade-prompt', 409) }
  if (drafts.get(id) !== upgradeDraft) { return rejectUpgrade('upgrade-draft-changed', 409) }
  const body = await req.json().catch(() => null)
  if (!body || typeof body.requestId !== 'string' ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(body.requestId) ||
      body.text !== upgradeDraft || (body.attachments !== undefined &&
        !(Array.isArray(body.attachments) && body.attachments.length === 0)) ||
      (body.behavior !== undefined && body.behavior !== null) ||
      Object.keys(body).some(key => !['text', 'requestId', 'attachments', 'behavior'].includes(key))) {
    return rejectUpgrade('unexpected-upgrade-prompt', 400)
  }
  // Parsing may yield to another request. From here through append there is no await.
  if (upgradeAccepted) { return rejectUpgrade('duplicate-upgrade-prompt', 409) }
  if (drafts.get(id) !== upgradeDraft) { return rejectUpgrade('upgrade-draft-changed', 409) }
  const requestIdSha256 = digest(body.requestId)
  upgradeAccepted = { session: id, sessionCookie: true, csrfCookieAndHeader: true, textSha256: digest(body.text),
    requestIdSha256, attachmentCount: 0, behavior: null }
  const turn = [{ role: 'user', content: body.text }, { role: 'assistant', content: [
    { type: 'text', text: `Synthetic upgrade reply ${requestIdSha256.slice(0, 12)}` },
  ] }]
  rows.push(...turn)
  upgradePhase = 'replied'
  for (const message of turn) { broadcast(id, { type: 'message_end', message }) }
  return json({ disposition: 'started' })
}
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
      if (id === 'thread') { threadSince = since }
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
      if (form.email !== owner || form.password !== password || (upgrade && auth.login > 0)) {
        if (upgrade) { upgradeBlockedWrites++ }
        return failure('invalid-credentials', 401)
      }
      auth.login++
      const headers = new Headers()
      headers.append('set-cookie', `bangent_session=${token}; Path=/; HttpOnly; Max-Age=3600`)
      headers.append('set-cookie', `bangent_csrf=${csrf}; Path=/; Max-Age=3600`)
      return json({ user }, 200, headers)
    }
    if (pathname === '/qa/state' && req.method === 'GET') {
      return json({ host, revision, rows: rows.length, auth, snapshots, threadStreams: feeds.get('thread').size,
        threadSince, delivered, requests, exportReads })
    }
    if (upgrade && pathname === '/qa/upgrade') {
      if (req.headers.get('x-upgrade-qa-control') !== upgradeControl) { return failure('not-found', 404) }
      if (req.method === 'GET') { return json(upgradeState()) }
      if (req.method === 'POST') {
        if (upgradePhase !== 'retaining' || upgradePromptAttempts !== 0 || upgradeBlockedWrites !== 0 ||
            auth.login !== 1 || auth.me < 2 ||
            drafts.get('thread') !== upgradeDraft || upgradeDraftReads < 2 || !feeds.get('thread').size) {
          return failure('upgrade-not-ready', 409)
        }
        upgradePhase = 'armed'
        return json(upgradeState())
      }
    }
    const upgradeSend = upgrade && req.method === 'POST' && /^\/api\/sessions\/[^/]+\/prompt$/.test(pathname)
    if (upgradeSend) { upgradePromptAttempts++ }
    if (upgrade && /^(POST|PUT|PATCH|DELETE)$/.test(req.method) && !upgradeSend &&
        !(req.method === 'PUT' && pathname === '/api/sessions/thread/draft')) {
      upgradeBlockedWrites++
      return failure('upgrade-mutation-blocked', 405)
    }
    if (sharing && pathname === '/qa/share-expected' && req.method === 'GET') { return json(expectedShare) }
    if (sharing && pathname === '/qa/share-limit' && req.method === 'POST') {
      shareLimit = true
      return json({ shareLimit })
    }
    if (sharing && pathname === '/qa/reset' && req.method === 'POST') {
      broadcast('thread', { type: 'bangent_reset' })
      return json({ host, revision, ...delivered.at(-1) })
    }
    if (!upgrade && pathname === '/qa/append' && req.method === 'POST') {
      const text = `SSE append ${rows.length}`
      const message = { role: 'user', content: text }
      rows.push(message)
      broadcast('thread', { type: 'message_end', message })
      return json({ text, cursor: cursor() })
    }
    if (!upgrade && pathname === '/qa/revision' && req.method === 'POST') {
      revision = `hist-r${serial + 1}`
      if (searchParams.has('host')) { host = `host-r${serial + 1}` }
      broadcast('thread', { type: 'bangent_reset' })
      return json({ host, revision })
    }
    const refuse = upgradeSend ? rejectUpgrade : failure
    if (!authorized(req)) { return refuse('unauthorized', 401) }
    if ((req.method === 'POST' || req.method === 'PUT') && req.headers.get('x-csrf-token') !== csrf) {
      return refuse('csrf', 403)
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
    if (!match) { return refuse('not-found', 404) }
    const [, id, action] = match
    const saved = messages[id]
    if (upgradeSend) { return upgradePrompt(req, id) }
    const trace = searchParams.get('trace')
    // Android's live snapshot sends trace=summary with compact=1 as a fallback, not as an export.
    const compact = sharing && trace === null && searchParams.get('compact') === '1'
    if (!action) {
      if (!compact) { snapshots[id]++ }
      if (upgrade && id === 'thread' && drafts.get(id) === upgradeDraft) { upgradeDraftReads++ }
      const page = compact ? exportPage(saved, saved.length) : { base: Math.max(0, saved.length - 24), messages: saved.slice(-24) }
      const snapshot = { session: sessions.find(session => session.id === id), draft: drafts.get(id) ?? '',
        view: { host: { status: 'running' }, messages: page.messages }, cursor: cursor(),
        history: { before: before(page.base, compact ? host : revision) }, traceEpoch: revision }
      return compact ? exportResponse(id, null, snapshot) : json(snapshot)
    }
    if (action === 'events') { return sse(id, req) }
    if (action === 'draft' && req.method === 'PUT') {
      drafts.set(id, (await req.json()).draft)
      if (upgrade && id === 'thread') { upgradeDraftWrites++ }
      return json({ ok: true })
    }
    if (action === 'stats' || action === 'choices') { return json({}) }
    if (action === 'search') {
      const { query } = await req.json()
      const hits = id === 'thread' && query === 'needle' ? [{ messageIndex: 2, contentIndex: 0, before: before(3),
        matchIndex: 0, offset: 0, length: 6, field: 'text' }] : []
      return json({ hits, next: null, traceEpoch: revision })
    }
    if (action === 'history' && searchParams.has('after')) {
      const after = searchParams.get('after')
      const epoch = searchParams.get('traceEpoch')
      requests.push({ id, after, epoch, trace })
      const match = /^([\w-]+):(\d+)$/.exec(after)
      const start = Number(match?.[2] ?? -1)
      if (epoch !== revision || match?.[1] !== revision || start < 0 || start >= saved.length || trace !== 'summary') {
        return failure('stale-cursor', 409)
      }
      const end = Math.min(saved.length, start + 24)
      return json({ after: end < saved.length ? `${revision}:${end}` : null, messages: saved.slice(start, end) })
    }
    if (action === 'history') {
      const previous = searchParams.get('before')
      const epoch = searchParams.get('traceEpoch')
      if (!compact) { requests.push({ id, before: previous, epoch, trace }) }
      const match = /^([\w-]+):(\d+)$/.exec(previous ?? '')
      const end = Number(match?.[2] ?? 0)
      if (epoch !== revision || match?.[1] !== (compact ? host : revision) || end <= 0 || end > saved.length ||
          trace !== (compact ? null : 'summary')) {
        return failure('stale-cursor', 409)
      }
      if (compact) {
        const page = exportPage(saved, end)
        return exportResponse(id, previous, { before: before(page.base, host), messages: page.messages })
      }
      const base = Math.max(0, end - 24)
      return json({ before: before(base), messages: saved.slice(base, end) })
    }
    return failure('not-found', 404)
  },
})
process.stdout.write(`Round 9 reading fixture at ${server.url.origin} (synthetic data only)\n`)
