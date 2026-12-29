import { afterEach, expect, test } from 'bun:test'
import { join } from 'node:path'
import { csrfHeader, formatCursor, loginGenerationHeader, maxSessionSearchQueryLength, parseCursor, paths } from '@bangent/protocol'
import type { AgentMessage, SessionAnswer, SessionSearchAnswer, SessionSearchBody, SessionSearchHit, SessionSearchView, SessionSnapshot, TraceDetails, TraceHistory, TraceSnapshot } from '@bangent/protocol'
import { createClient } from '@bangent/sdk'
import { ownerEmail, ownerPassword } from './auth/helpers'
import { agentDirOf, boot, cleanup, follow, projectsOf, put, settled, tempBase } from './helpers'
import type { Booted } from './helpers'

const servers: Array<Booted> = []
async function start(base = tempBase()) {
  const server = await boot(base, { env: { BANGENT_PROVIDER: 'fake' } })
  servers.push(server)
  return server
}
afterEach(async () => {
  for (const server of servers.splice(0)) {await server.close()}
  cleanup()
})

async function turn(server: Booted, id: string, text: string) {
  const from = await server.snapshot(id)
  expect((await server.prompt(id, text)).status).toBe(200)
  await follow(server, id, settled, { from })
}

const clientFor = (server: Booted) => createClient({ baseUrl: 'http://localhost', fetch: (input, init) => server.app.fetch(new Request(input, init)) })

async function remaining(client: ReturnType<typeof createClient>, id: string, query: string, view: SessionSearchView, first?: SessionSearchAnswer) {
  const initial = first ?? await client.sessions.search(id, { query, view })
  let page = initial
  const hits = [...initial.hits]
  const seen = new Set<string>()
  while (page.next !== null) {
    expect(seen.has(page.next)).toBe(false)
    expect(seen.size).toBeLessThan(80)
    seen.add(page.next)
    page = await client.sessions.search(id, { query, view, cursor: page.next })
    expect(page.traceEpoch).toBe(initial.traceEpoch)
    expect(page.hits.length).toBeLessThanOrEqual(32)
    hits.push(...page.hits)
  }
  return hits
}

const historyUrl = (id: string, before: string, view: SessionSearchView, traceEpoch?: string) => {
  const params = new URLSearchParams({ before })
  if (view === 'summary') {params.set('trace', 'summary')} else {params.set('compact', '1')}
  if (traceEpoch !== undefined) {params.set('traceEpoch', traceEpoch)}
  return `${paths.history(id)}?${params}`
}

const cursorOf = (snapshot: SessionSnapshot) => {
  const cursor = parseCursor(snapshot.cursor ?? '')
  if (!cursor || !snapshot.traceEpoch) {throw new Error('Expected a readable snapshot.')}
  return cursor
}

const required = <T>(value: T | null | undefined, label: string): T => {
  if (value === undefined || value === null) {throw new Error(`Expected ${label}.`)}
  return value
}

const views = ['compact', 'summary'] as const
const text = (content: string) => ({ type: 'text' as const, text: content })

test('both views find a unique pre-snapshot hit; appending does not expand a running search', async () => {
  const server = await start()
  const client = clientFor(server)
  const id = await server.session()
  const query = 'SÖK🧩-old'
  const early = `${'x'.repeat(104_857)}sök🧩-OLD`
  await turn(server, id, early)
  await turn(server, id, `${'z'.repeat(150_000)} [[echo]]`)
  await turn(server, id, `${'y'.repeat(150_000)} [[echo]]`)
  const compact = await client.sessions.get(id, { compact: true })
  const summary = (await server.call<TraceSnapshot>('GET', `${paths.session(id)}?trace=summary`)).body
  const revision = required(compact.traceEpoch, 'compact revision')
  expect(summary.traceEpoch).toBe(revision)
  for (const snapshot of [compact, summary]) {
    const before = required(snapshot.history.before, 'older page')
    expect(JSON.stringify(snapshot.view.messages)).not.toContain('sök🧩-OLD')
    const view = snapshot === compact ? 'compact' : 'summary'
    const earlier = await server.call<TraceHistory>('GET', historyUrl(id, before, view, revision))
    expect(earlier.status).toBe(200)
    expect(earlier.body.before).not.toBeNull()
  }

  const started = new Map<SessionSearchView, SessionSearchAnswer>()
  for (const view of views) {
    const response = await client.sessions.search(id, { query, view }, { signal: AbortSignal.timeout(10_000) })
    expect(response.hits).toEqual([])
    expect(response.next).not.toBeNull()
    expect(response.traceEpoch).toBe(revision)
    expect(JSON.stringify(response)).not.toContain(query)
    started.set(view, response)
  }
  const other = await server.session()
  await server.snapshot(other)
  const compactFirst = required(started.get('compact'), 'compact search')
  const next = required(compactFirst.next, 'search continuation')
  const tampered = `${next.slice(0, -1)}${next.endsWith('a') ? 'b' : 'a'}`
  for (const [sessionId, body] of [
    [other, { query, cursor: next }],
    [id, { query: `${query} `, cursor: next }],
    [id, { query, cursor: next, view: 'summary' }],
    [id, { query, cursor: tampered }],
  ] satisfies Array<[string, SessionSearchBody]>) {
    const invalid = await server.call('POST', paths.search(sessionId), body)
    expect(invalid).toMatchObject({ status: 409, body: { error: { code: 'stale-cursor' } } })
  }

  await turn(server, id, `append ${query}`)
  expect((await client.sessions.get(id)).traceEpoch).toBe(revision)
  const anchors = new Map<SessionSearchView, SessionSearchHit>()
  for (const view of views) {
    const hits = await remaining(client, id, query, view, required(started.get(view), 'initial search'))
    expect(hits).toHaveLength(1)
    const [hit] = hits
    expect(hit).toMatchObject({ field: 'text', matchIndex: 0, contentIndex: 0, offset: 104_857, length: query.length })
    const found = await server.call<TraceHistory>('GET', historyUrl(id, hit.before, view, revision))
    expect(found.status).toBe(200)
    const oldest = found.body.messages.at(-1)
    expect(oldest).toMatchObject({ role: 'user' })
    expect(JSON.stringify(oldest)).toContain(early)
    expect(parseCursor(hit.before)?.seq).toBe(hit.messageIndex + 1)
    expect(await remaining(client, id, query, view)).toHaveLength(3)
    anchors.set(view, hit)
  }

  const from = await server.snapshot(id)
  expect((await server.request('POST', paths.bash(id), { command: 'printf appended-through-replacement' })).status).toBe(202)
  await follow(server, id, (_view, record) => record.type === 'bangent_messages', { from })
  const after = await server.snapshot(id)
  expect(after.traceEpoch).not.toBe(revision)
  expect(cursorOf(after).epoch).toBe(cursorOf(from).epoch)
  for (const view of views) {
    const continuation = required(started.get(view)?.next, 'search continuation')
    expect(await server.call('POST', paths.search(id), { query, view, cursor: continuation })).toMatchObject({ status: 409, body: { error: { code: 'stale-cursor' } } })
    const hit = required(anchors.get(view), 'search anchor')
    expect(await server.call('GET', historyUrl(id, hit.before, view, revision))).toMatchObject({ status: 409, body: { error: { code: 'stale-cursor' } } })
  }
  const compactBefore = required(compact.history.before, 'compact older page')
  expect(await server.call('GET', historyUrl(id, compactBefore, 'compact', revision))).toMatchObject({ status: 409, body: { error: { code: 'stale-cursor' } } })
  expect((await client.sessions.history(id, compactBefore, { compact: true })).messages.length).toBeGreaterThan(0)

  const onCurrentBranch = await client.sessions.search(id, { query })
  const onCurrentHit = required((await remaining(client, id, query, 'compact', onCurrentBranch))[0], 'branch search anchor')
  const forkAt = required((await client.sessions.forkPoints(id)).at(-1), 'fork point')
  const fork = await server.call<SessionAnswer>('POST', paths.fork(id), { entryId: forkAt.entryId })
  expect(fork.status).toBe(201)
  expect(await server.call('POST', paths.search(id), { query, cursor: onCurrentBranch.next })).toMatchObject({ status: 409, body: { error: { code: 'stale-cursor' } } })
  expect(await server.call('GET', historyUrl(id, onCurrentHit.before, 'compact', onCurrentBranch.traceEpoch))).toMatchObject({ status: 409, body: { error: { code: 'stale-cursor' } } })
  expect(await server.call('POST', paths.search(fork.body.session.id), { query, cursor: onCurrentBranch.next })).toMatchObject({ status: 409, body: { error: { code: 'stale-cursor' } } })
}, 60_000)

test('a literal Unicode match can cross a text window; dense matches resume at the exact next occurrence', async () => {
  const server = await start()
  const client = clientFor(server)
  const id = await server.session()
  await turn(server, id, `${'p'.repeat(4095)}${'🧩.[a] '.repeat(70)}`)
  const query = ' 🧩.[A] '
  const first = await client.sessions.search(id, { query })
  expect(first.hits).toHaveLength(32)
  expect(first.hits[0]).toMatchObject({ offset: 4095, length: 6, matchIndex: 0 })
  const all = await remaining(client, id, query, 'compact', first)
  expect(all.map(({ offset, matchIndex }) => [offset, matchIndex])).toEqual(Array.from({ length: 70 }, (_, i) => [4095 + 7 * i, i]))
}, 30_000)

test('tool and thought positions can be unfolded in the same version without exposing hidden fields', async () => {
  const server = await start()
  const client = clientFor(server)
  const id = await server.session()
  const callId = 'tool-1'
  const marker = 'shown-marker'
  const hidden = 'hidden-marker'
  const messages: Array<AgentMessage> = [
    { role: 'system', timestamp: 1, content: hidden },
    { role: 'user', timestamp: 2, content: [text('hello'), ...Array.from({ length: 140 }, () => ({ type: 'image' as const, mimeType: 'image/png', data: hidden }))] },
    { role: 'assistant', timestamp: 3, stopReason: 'toolUse', content: [
      { type: 'thinking', thinking: marker },
      { type: 'thinking', thinking: hidden, redacted: true },
      { type: 'toolCall', id: callId, name: marker, arguments: { path: marker, token: hidden, command: hidden } },
    ] },
    { role: 'toolResult', timestamp: 4, toolCallId: callId, toolName: marker, isError: false, content: [text(hidden)], details: { patch: `+${marker}`, private: hidden } },
    { role: 'assistant', timestamp: 5, stopReason: 'stop', content: [text(`\`\`\`diff\n+${marker}\n\`\`\``)] },
    { role: 'custom', timestamp: 6, customType: 'hidden', content: hidden, display: false },
  ]
  const file = join(server.base, 'saved.jsonl')
  put(file, [{ type: 'session', version: 3, id, cwd: projectsOf(server.base) },
    ...messages.map((message, index) => ({ type: 'message', id: `entry${index}`, parentId: index === 0 ? null : `entry${index - 1}`, message })),
  ].map((entry) => JSON.stringify(entry)).join('\n'))
  server.store.setPiSessionFile(id, file)
  const snapshot = await client.sessions.get(id, { compact: true })
  const epoch = cursorOf(snapshot).epoch
  const revision = required(snapshot.traceEpoch, 'compact revision')
  for (const view of views) {
    const initial = await client.sessions.search(id, { query: marker, view })
    expect(initial.hits).toEqual([])
    expect(initial.next).not.toBeNull()
    const hits = await remaining(client, id, marker, view, initial)
    expect(hits.map((hit) => hit.field)).toEqual(['thinking', 'tool-name', 'tool-target', 'tool-diff', 'text'])
    expect(await remaining(client, id, hidden, view)).toEqual([])
    const patch = required(hits.find((hit) => hit.field === 'tool-diff'), 'patch hit')
    expect(patch.toolCallId).toBe(callId)
    const page = await server.call<TraceHistory>('GET', historyUrl(id, patch.before, view, revision))
    expect(page.body.messages.at(-1)).toMatchObject({ role: 'toolResult', toolCallId: callId, outputDeferred: true })
    const raw = await client.sessions.history(id, formatCursor({ epoch, seq: patch.messageIndex + 1 }), { traceEpoch: revision })
    expect(raw.messages.at(-1)).toMatchObject({ role: 'toolResult', toolCallId: callId, details: { patch: `+${marker}` } })
    if (view === 'summary') {
      const [thought] = hits
      const detailsUrl = `${paths.session(id)}/trace?${new URLSearchParams({ from: formatCursor({ epoch: revision, seq: thought.messageIndex }), end: String(thought.messageIndex + 1) })}`
      const details = await server.call<TraceDetails>('GET', detailsUrl)
      expect(details.body.assistants[0]).toMatchObject({ index: thought.messageIndex, content: expect.arrayContaining([{ type: 'thinking', thinking: marker, contentIndex: thought.contentIndex }]) })
    }
  }
  const withTool = await server.session()
  await turn(server, withTool, '[[bash: printf plain-tool-output]]')
  const hits = await remaining(client, withTool, 'plain-tool-output', 'compact')
  const output = required(hits.find((hit) => hit.field === 'tool-output'), 'plain tool output hit')
  expect(output.toolCallId).toBeTruthy()
}, 30_000)

test('compact search skips hidden follow-up traces but locates the visible check name and URL', async () => {
  const server = await start()
  const client = clientFor(server)
  const id = await server.session()
  const check = '安卓构建'
  const link = 'https://github.com/demo/project/actions/runs/123/job/456'
  const note = `CI · demo/project#42 · aaaaaaaaaaaa · 有必跑检查未通过，继续跟踪。\n• ${check}\n${link}`
  const messages: Array<AgentMessage> = [
    { role: 'user', timestamp: 1, content: '请继续跟进' },
    { role: 'assistant', timestamp: 2, stopReason: 'toolUse', content: [
      { type: 'toolCall', id: 'watch', name: 'follow_up', arguments: { path: 'hidden-target' } },
      { type: 'toolCall', id: 'other', name: 'visible-tool', arguments: { path: 'visible-file' } },
    ] },
    { role: 'toolResult', timestamp: 3, toolCallId: 'watch', toolName: 'follow_up', isError: false, content: [text(`Scheduled private-id: ${check}`)] },
    { role: 'toolResult', timestamp: 4, toolCallId: 'other', toolName: 'visible-tool', isError: false, content: [text('visible-output')] },
    { role: 'assistant', timestamp: 5, stopReason: 'stop', content: [text('已安排。')] },
  ]
  const file = join(server.base, 'follow-up.jsonl')
  put(file, [{ type: 'session', version: 3, id, cwd: projectsOf(server.base) },
    ...messages.map((message, index) => ({ type: 'message', id: `entry${index}`, parentId: index === 0 ? null : `entry${index - 1}`, message })),
    { type: 'custom_message', id: 'notice', parentId: 'entry4', timestamp: new Date().toISOString(), customType: 'bangent-follow-up', display: true, content: note },
  ].map(entry => JSON.stringify(entry)).join('\n'))
  server.store.setPiSessionFile(id, file)
  const snapshot = await client.sessions.get(id, { compact: true, openUI: 2 })
  const traceEpoch = required(snapshot.traceEpoch, 'compact revision')
  for (const [query, field] of [['follow_up', 'tool-name'], ['hidden-target', 'tool-target'], ['Scheduled', 'tool-output']] as const) {
    expect(await remaining(client, id, query, 'compact')).toEqual([])
    const summary = await remaining(client, id, query, 'summary')
    expect(summary.map(hit => [hit.field, hit.toolCallId])).toEqual([[field, 'watch']])
  }
  for (const view of views) {
    const hits = await remaining(client, id, 'visible-', view)
    expect(hits.map(hit => hit.field)).toEqual(['tool-name', 'tool-target', 'tool-output'])
  }
  for (const query of [check, link]) {
    const hits = await remaining(client, id, query, 'compact')
    expect(hits).toHaveLength(1)
    const [hit] = hits
    expect(hit).toMatchObject({ field: 'note', messageIndex: 5, contentIndex: 0, offset: note.indexOf(query), length: query.length })
    const page = await client.sessions.history(id, hit.before, { compact: true, openUI: 2, traceEpoch })
    const saved = page.messages.at(-1)
    expect(saved).toMatchObject({ role: 'custom', display: true, content: note })
    expect(saved?.role === 'custom' && saved.content.slice(hit.offset, hit.offset + hit.length)).toBe(query)
  }
})

test('an in-place Pi branch change invalidates anchors and drops the abandoned branch from search', async () => {
  const base = tempBase()
  put(join(agentDirOf(base), 'extensions', 'rewind.ts'), `export default function (pi) {
    pi.registerCommand('rewind', { handler: async (_args, ctx) => {
      const last = ctx.sessionManager.getBranch().findLast((entry) => entry.type === 'message' && entry.message.role === 'user')
      await ctx.navigateTree(last.id)
    } })
  }`)
  const server = await start(base)
  const client = clientFor(server)
  const id = await server.session()
  await turn(server, id, 'keep-this-turn')
  const query = 'inactive-only'
  await turn(server, id, `${query}${'z'.repeat(40_000)}`)
  const before = await client.sessions.search(id, { query })
  const anchor = required(before.hits[0], 'old branch hit')
  const continuation = required(before.next, 'old branch continuation')
  const from = await server.snapshot(id)
  expect((await server.prompt(id, '/rewind')).status).toBe(200)
  await follow(server, id, (_view, record) => record.type === 'bangent_messages', { from })
  expect(await server.call('POST', paths.search(id), { query, cursor: continuation })).toMatchObject({ status: 409, body: { error: { code: 'stale-cursor' } } })
  expect(await server.call('GET', historyUrl(id, anchor.before, 'compact', before.traceEpoch))).toMatchObject({ status: 409, body: { error: { code: 'stale-cursor' } } })
  expect(await remaining(client, id, query, 'compact')).toEqual([])
  expect(await remaining(client, id, 'keep-this-turn', 'summary')).toHaveLength(2)
}, 30_000)

test('cold, trust-pending, failed, empty and single-page reads are distinguishable', async () => {
  const base = tempBase()
  put(join(projectsOf(base), 'repo', '.pi', 'settings.json'), {})
  put(join(projectsOf(base), 'clean', 'test.txt'), '')
  const server = await start(base)
  const client = clientFor(server)
  const id = await server.session('clean')
  expect(await server.call('POST', paths.search(id), { query: 'x' })).toMatchObject({ status: 503, body: { error: { code: 'pi-unavailable' } } })
  const trustId = await server.session('repo')
  const pending = await client.sessions.get(trustId, { compact: true })
  expect(pending.trust).toBeDefined()
  expect(pending.traceEpoch).toBeUndefined()
  const broken = await server.session('clean')
  server.store.setPiSessionFile(broken, server.base)
  const failed = await client.sessions.get(broken)
  expect(failed.traceEpoch).toBeUndefined()
  expect(failed.trust).toBeUndefined()
  expect(failed.view.host).toMatchObject({ status: 'exited', error: expect.any(String) })

  const empty = await client.sessions.get(id)
  expect(empty.history).toEqual({ before: null })
  const emptyRevision = required(empty.traceEpoch, 'empty snapshot revision')
  expect(await client.sessions.search(id, { query: 'x' })).toEqual({ hits: [], next: null, traceEpoch: emptyRevision })
  await turn(server, id, 'one saved message')
  const one = await client.sessions.get(id, { compact: true })
  expect(one.history).toEqual({ before: null })
  const revision = required(one.traceEpoch, 'single-page revision')
  expect(revision).toBe(emptyRevision)
  expect((await client.sessions.search(id, { query: 'x' })).hits).toEqual([])
  expect(await client.sessions.search(id, { query: '  ' })).toEqual({ hits: [], next: null, traceEpoch: revision })
  const short = await client.sessions.search(id, { query: 'a' })
  expect(short.hits.length).toBeGreaterThan(0)
  expect(short.next).toBeNull()
}, 30_000)

test('only the owner cookie session with valid CSRF may search; invalid bodies are bounded and not quoted', async () => {
  const server = await start()
  const id = await server.session()
  await server.snapshot(id)
  await server.call('PATCH', paths.session(id), { shared: true })
  const origin = 'http://localhost'
  const url = `${origin}${paths.search(id)}`
  const query = 'do-not-reflect-search-1234567890'
  const body = JSON.stringify({ query })
  const raw = (headers: HeadersInit) => server.api.fetch(new Request(url, { method: 'POST', body, headers }))
  expect((await raw({ origin })).status).toBe(401)
  const login = await server.api.fetch(new Request(`${origin}${paths.login}`, {
    method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ email: ownerEmail, password: ownerPassword }),
  }))
  expect(login.status).toBe(200)
  const cookie = login.headers.getSetCookie().map((part) => part.split(';', 1)[0]).join('; ')
  const forbidden = await raw({ origin, cookie, [loginGenerationHeader]: required(login.headers.get(loginGenerationHeader), 'login generation') })
  expect(forbidden.status).toBe(403)
  expect(await forbidden.json()).toMatchObject({ error: { code: 'csrf' } })
  expect((await raw({ origin: 'https://elsewhere.test', cookie, [csrfHeader]: 'ignored' })).status).toBe(403)
  const access = required(server.pi.platformAccess, 'platform bearer configuration')
  for (const key of [access.ownerKey, access.sessionKey(id)]) {
    expect((await raw({ authorization: `Bearer ${key}` })).status).toBe(401)
  }
  const other = server.store.forOwner('not-the-owner').create({ cwd: projectsOf(server.base) })
  expect((await server.request('POST', paths.search(other.id), { query })).status).toBe(404)
  expect((await server.request('POST', paths.search(id), { query })).headers.get('cache-control')).toBe('no-store')
  for (const [value, status] of [
    ['{', 400], [{}, 400], [{ query, view: 'raw' }, 400], [{ query, cursor: 'garbage' }, 400],
    [{ query: query.repeat(maxSessionSearchQueryLength) }, 413], [{ query: 'x'.repeat(maxSessionSearchQueryLength + 1) }, 400],
    [{ query, extra: query }, 400],
  ] satisfies Array<[unknown, number]>) {
    const response = await server.request('POST', paths.search(id), value)
    expect(response.status).toBe(status)
    expect(await response.text()).not.toContain(query)
  }
  const rejectedUrl = await server.request('POST', `${paths.search(id)}?q=${query}`, { query })
  expect(rejectedUrl.status).toBe(400)
  expect(await rejectedUrl.text()).not.toContain(query)
  expect(server.logs.join('\n')).not.toContain(query)
}, 30_000)
