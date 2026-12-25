import { afterEach, expect, test } from 'bun:test'
import type { SessionHistory, SessionSearchAnswer, SessionSnapshot } from '@bangent/protocol'
import { agentDirOf, assistantText, boot, cleanup, frames, parseTestBody, put, tempBase } from './helpers'
import type { Booted, Frame } from './helpers'

afterEach(cleanup)

const answer = 'The initial budget is 125.'
const program = '```openui-live\nroot = Col([amount])\namount = Input($budget)\n```'
const reply = `${answer}\n\n${program}`
const prompt = 'Show an interactive budget.'
const only = 'Show an editable budget.'
const burst = 'Give me an editable budget.'
const markdown = 'Show an editable list.'
const literal = '```js\nconst x = "```";\n```'
const empty = 'Show a checkable list.'
const code = 'Explain the interactive code example.'
const chinese = '这条交互回复无法显示，请重试。'
const english = 'This interactive reply cannot be displayed. Please try again.'
const compact = 'compact=1'
const capable = 'compact=1&openui=1'
const summary = 'trace=summary&compact=1&openui=1'

async function setup(output: string, stream = false) {
  const base = tempBase()
  put(`${agentDirOf(base)}/extensions/answer.ts`, `export default function (pi) {
    // The first response comes from a v1 producer; the second is literal Markdown.
    let legacy = false
    for (const event of ['message_start', 'message_end']) {
      pi.on(event, ({ message }) => {
        if (message.role === 'assistant') message.interactiveReply = legacy
      })
    }
    pi.on('before_provider_request', ({ payload }) => {
      if (payload.model !== 'fake-1') return
      const last = payload.messages.at(-1)
      const prior = payload.messages.filter(m => m.role === 'assistant')
      legacy = prior.length === 0
      let content = ${JSON.stringify((stream ? '[[stream-echo]]' : '[[echo]]') + output)}
      if (!legacy) {
        content = prior.map(m => m.content).join('') === ${JSON.stringify(program)}
          ? ${JSON.stringify('[[echo]]' + reply)} : '[[echo]]Unexpected model history'
      }
      return { ...payload, messages: [...payload.messages.slice(0, -1), { ...last, content }] }
    })
  }`)
  return boot(base, { env: { BANGENT_PROVIDER: 'fake' } })
}

async function watch(server: Booted, id: string, cursor: string, query: string, headers: Record<string, string> = {}) {
  const response = await server.request('GET', `/api/sessions/${id}/events?${query}`, undefined, { 'last-event-id': cursor, ...headers })
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toContain('no-store')
  expect(response.headers.get('cache-control')).toContain('no-transform')
  return frames(response)
}

async function collect(stream: AsyncGenerator<Frame>, inspect?: (frame: Frame) => Promise<void>) {
  const seen: Array<Frame> = []
  for await (const frame of stream) {
    seen.push(frame)
    await inspect?.(frame)
    if (frame.record.type === 'agent_settled') {return seen}
    expect(frame.record.type).not.toBe('bangent_reset')
  }
  throw new Error('Expected a settled run')
}

const deltas = (seen: Array<Frame>) => seen.flatMap(({ record }) => record.type === 'message_update' && record.assistantMessageEvent.type === 'text_delta' ? [record.assistantMessageEvent.delta] : [])
const sequence = (seen: Array<Frame>) => seen.map(({ id, record }) => [id, record.type, record.type === 'message_update' && record.assistantMessageEvent.type])

function expectPlain(seen: Array<Frame>) {
  for (const { record } of seen) {
    const payload = record.type === 'agent_end' ? record.messages.filter(m => m.role === 'assistant') : record
    if ('message' in record && typeof record.message === 'object' && record.message.role === 'system') {continue}
    expect(JSON.stringify(payload)).not.toMatch(/`|openui-live|root =|\$budget/)
  }
}

for (const stop of [false, true]) {
  test(`one login, three live readers and a replay after the marker (${stop ? 'Stop' : 'complete'})`, async () => {
    const server = await setup(reply, true)
    try {
      const id = await server.session()
      const path = `/api/sessions/${id}`
      const cursor = (await server.snapshot(id)).cursor ?? ''
      const [legacy, android, web] = await Promise.all([compact, summary, capable].map(q => watch(server, id, cursor, q)))
      const old = collect(legacy)
      const light = collect(android)
      let mid = ''
      const raw = collect(web, async ({ record }) => {
        if (record.type !== 'message_update' || record.assistantMessageEvent.type !== 'text_delta' || !record.assistantMessageEvent.delta.includes('root =')) {return}
        const views = await Promise.all([compact, summary, capable].map(async q => (await server.call<SessionSnapshot>('GET', `${path}?${q}`)).body.view))
        mid = JSON.stringify(views.map(v => v.streaming))
        if (stop) {expect((await server.call('POST', `${path}/abort`, {})).status).toBe(200)}
      })
      expect((await server.prompt(id, prompt)).status).toBe(200)
      const [plain, reduced, active] = await Promise.all([old, light, raw])
      expect(deltas(active).join('')).toContain('root =')
      expect(active.some(({ record }) => record.type === 'message_end' && record.message.role === 'assistant' && record.message.stopReason === (stop ? 'aborted' : 'stop'))).toBe(true)
      expect(sequence(plain)).toEqual(sequence(active))
      for (const type of ['turn_end', 'agent_end'] as const) {expect(plain.map(({ record }) => record.type)).toContain(type)}
      for (const seen of [plain, reduced]) {
        expect(deltas(seen).join('').trim()).toBe(answer)
        expectPlain(seen)
      }
      expect(mid.match(/root =/g)).toHaveLength(1)
      expect(mid.match(/initial budget/g)).toHaveLength(3)
      const marker = active.findIndex(({ record }) => record.type === 'message_update' && record.assistantMessageEvent.type === 'text_delta' && record.assistantMessageEvent.delta.includes('openui-live'))
      expect(marker).toBeGreaterThan(0)
      const from = active[marker].id ?? ''
      const replay = await collect(await watch(server, id, from, compact))
      expect(replay).toEqual(plain.slice(marker + 1))
      expect(deltas(replay).join('')).toBe('')
      expect(await collect(await watch(server, id, from, capable))).toEqual(active.slice(marker + 1))
      expect(await collect(await watch(server, id, from, `${capable}&openui=0`))).toEqual(replay)
      expect(assistantText((await server.snapshot(id)).view)).toContain('root =')
      const search = (await server.call<SessionSearchAnswer>('POST', `${path}/search`, { query: 'initial', view: 'compact' })).body
      expect(search.hits).toMatchObject([{ field: 'text', contentIndex: 0, offset: 4 }])
      const hit = search.hits[0]
      for (const page of [`before=${hit.before}`, `after=${hit.before.split(':')[0]}:${hit.messageIndex}`]) {
        const route = `${path}/history?${page}&traceEpoch=${search.traceEpoch}`
        expect(await (await server.request('GET', `${route}&${compact}`)).text()).not.toContain('root =')
        expect(await (await server.request('GET', `${route}&${capable}`)).text()).toContain('root =')
      }
    } finally {await server.close()}
  })
}

test('the first chunk can contain the whole reply, including its program', async () => {
  const server = await setup(reply)
  try {
    const id = await server.session()
    const cursor = (await server.snapshot(id)).cursor ?? ''
    expect((await server.prompt(id, burst)).status).toBe(200)
    for (const query of [compact, summary]) {
      const seen = await collect(await watch(server, id, cursor, query))
      expectPlain(seen)
      expect(deltas(seen).join('').trimEnd()).toBe(answer)
      const end = seen.flatMap(({ record }) => record.type === 'message_update' && record.assistantMessageEvent.type === 'text_end' ? [record.assistantMessageEvent.content.trimEnd()] : [])
      expect(end).toEqual([answer])
    }
  } finally {await server.close()}
})

test('a literal inside a code block does not make its closing fence disappear from the hit page', async () => {
  const server = await setup(literal)
  try {
    const id = await server.session()
    const path = `/api/sessions/${id}`
    const cursor = (await server.snapshot(id)).cursor ?? ''
    expect((await server.prompt(id, markdown)).status).toBe(200)
    const seen = await collect(await watch(server, id, cursor, compact))
    for (const view of ['compact', 'summary']) {
      const { hits } = (await server.call<SessionSearchAnswer>('POST', `${path}/search`, { query: '```', view })).body
      expect(hits.map(hit => hit.offset)).toEqual([0, 17, 23])
      const hit = hits[2]
      const query = view === 'compact' ? compact : summary
      const page = await server.call<SessionHistory>('GET', `${path}/history?before=${hit.before}&${query}`)
      const row = page.body.messages[hit.messageIndex]
      expect(row.role === 'assistant' && row.content[hit.contentIndex]).toMatchObject({ text: literal })
    }
    for (const type of ['message_end', 'turn_end', 'agent_end']) {
      expect(JSON.stringify(seen.filter(frame => frame.record.type === type))).toContain(JSON.stringify(literal))
    }
  } finally {await server.close()}
})

test('a successful empty reply has one localized notice only for text readers', async () => {
  const server = await setup('')
  try {
    const id = await server.session()
    const cursor = (await server.snapshot(id)).cursor ?? ''
    expect((await server.prompt(id, empty)).status).toBe(200)
    for (const [query, language, expected] of [[compact, 'en', english], [summary, 'zh', chinese]] as const) {
      const headers = { 'accept-language': language }
      const seen = await collect(await watch(server, id, cursor, query, headers))
      expect(seen.filter(frame => JSON.stringify(frame).includes(expected)).map(frame => frame.record.type)).toEqual(['message_end'])
      const res = await server.request('GET', `/api/sessions/${id}?${query}`, undefined, headers)
      expect(assistantText(parseTestBody<SessionSnapshot>(await res.text()).view)).toBe(expected)
    }
    expect(assistantText((await server.snapshot(id)).view)).toBe('')
  } finally {await server.close()}
})

test('only the settled text projection gets one local notice, never search, a public share, Pi or a requested code example', async () => {
  const server = await setup(program)
  try {
    const id = await server.session()
    const path = `/api/sessions/${id}`
    const cursor = (await server.snapshot(id)).cursor ?? ''
    const zh = { 'accept-language': 'zh-CN' }
    const en = { ...zh, cookie: 'bangent_locale=en' }
    const collectFor = async (headers: Record<string, string>) => collect(await watch(server, id, cursor, compact, headers))
    const readers = [collectFor(zh), collectFor(en)]
    expect((await server.prompt(id, only)).status).toBe(200)
    const [first, second] = await Promise.all(readers)
    for (const [seen, notice] of [[first, chinese], [second, english]] as const) {
      expect(seen.filter(frame => JSON.stringify(frame).includes(notice)).map(frame => frame.record.type)).toEqual(['message_end'])
      expectPlain(seen)
    }
    async function read(query: string, headers: Record<string, string> = {}) {
      const res = await server.request('GET', `${path}?${query}`, undefined, headers)
      expect(res.headers.get('cache-control')).toContain('no-store')
      return assistantText(parseTestBody<SessionSnapshot>(await res.text()).view)
    }
    for (const value of ['', 'true', '01', '1%00', '1&openui=0', '1&openui=1']) {
      expect(await read(`${compact}&openui=${value}`)).toBe(english)
    }
    expect(await read(capable)).toBe(program)
    expect(await read('openui=0')).toBe(program)
    expect(await read(summary, zh)).toBe(chinese)
    expect(await read(`${capable}&trace=full&trace=summary`, zh)).toBe(chinese)
    expect(await read(`${capable}&compact=0`, zh)).toBe(chinese)
    expect(await read('trace=summary', { cookie: 'bangent_locale=zh' })).toBe(chinese)
    expect(await read(compact, en)).toBe(english)
    expect(await read(compact, { 'accept-language': 'en,zh;q=0' })).toBe(english)
    expect((await server.api.fetch(new Request(`http://localhost${path}?${capable}`))).status).toBe(401)
    expect((await server.call('PATCH', path, { shared: true })).status).toBe(200)
    const share = await server.api.fetch(new Request(`http://localhost/api/shared/sessions/${id}?${capable}`))
    expect(share.status).toBe(200)
    expect(await share.text()).not.toContain('assistant')
    const sessionFile = server.store.shared(id)?.pi_session_file
    if (!sessionFile) {throw new Error('Expected the Pi session file')}
    const saved = await Bun.file(sessionFile).text()
    expect(saved).toContain('root = Col')
    expect(saved).not.toContain(chinese)
    expect(saved).not.toContain(english)
    expect((await server.call('POST', `${path}/search`, { query: 'cannot be displayed', view: 'compact' })).body).toMatchObject({ hits: [] })
    expect((await server.call('POST', `${path}/search?openui=1`, { query: 'budget' })).status).toBe(400)
    const next = await watch(server, id, (await server.snapshot(id)).cursor ?? '', compact)
    expect((await server.prompt(id, code)).status).toBe(200)
    expect(deltas(await collect(next)).join('')).toBe(reply)
    expect(await read(compact)).toBe(`${english}\n${reply}`)
  } finally {await server.close()}
})
