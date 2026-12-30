import { afterEach, expect, test } from 'bun:test'
import { applyRecord, createClient, parseViewProgram, paths } from '@bangent/sdk'
import { locateHistoryHit } from '../src/chat/history-search'
import { createTranscriptSearch } from '../../../packages/agent/src/sessions/transcript-search'
import { agentDirOf, boot, cleanup, follow, put, settled, tempBase } from '../../../packages/server/test/helpers'
import { budgetPrompt, budgetReply, discussionPrompt, itineraryPrompt, itineraryReply, openUIFixtureExtension, ordinaryPrompt } from '../e2e/openui-fixtures'
import { readMarkdownExport } from '../src/chat/read-markdown-export'
import { blocksOf } from '../src/chat/transcript'
import { translator } from '../src/i18n/translate'
import { displayValue, openUIRows } from '../src/chat/openui-program'

afterEach(cleanup)

test('a fence spanning a search window does not hide prose, expose source or truncate a requested code example', () => {
  const search = createTranscriptSearch()
  const text = 'x'.repeat(4080) + 'visible text\n\n```openui-live\nroot = Col([secret])\n```'
  const hits = (prompt: string, query: string) => search({ sessionId: 'test', epoch: 'test', traceEpoch: 'test', messages: [
    { role: 'user', content: prompt, timestamp: 1 },
    { role: 'assistant', content: [{ type: 'text', text }], timestamp: 2, stopReason: 'stop' },
  ] }, { view: 'compact', query }).hits
  expect(hits(budgetPrompt, 'visible text')).toHaveLength(1)
  expect(hits(budgetPrompt, 'secret')).toHaveLength(0)
  expect(hits(discussionPrompt, 'secret')).toHaveLength(1)
})

test('Stop during a real SSE reply leaves only the readable answer in the transcript, replay and search', async () => {
  const base = tempBase()
  put(`${agentDirOf(base)}/extensions/openui.ts`, openUIFixtureExtension(`${base}/next.json`))
  put(`${base}/next.json`, { text: budgetReply, legacy: true })
  const server = await boot(base, { env: { BANGENT_PROVIDER: 'fake' } })
  try {
    const id = await server.session()
    const client = createClient({ baseUrl: 'http://localhost', fetch: (input, init) => server.app.fetch(new Request(input, init)) })
    const from = await server.snapshot(id)
    expect((await server.prompt(id, budgetPrompt)).status).toBe(200)
    const live = await follow(server, id, view => blocksOf(view).some(block => block.kind === 'text' && block.program?.includes('Input(')), { from })
    expect(live.view.running).toBe(true)
    expect(await client.sessions.abort(id)).toEqual({ ok: true })
    const done = await follow(server, id, settled, { from })
    expect(done.view.messages.at(-1)).toMatchObject({ role: 'assistant', stopReason: 'aborted' })
    const answer = budgetReply.split('\n')[0]
    const [chat, plain] = await Promise.all([
      client.sessions.get(id, { compact: true, openUI: true }), client.sessions.get(id, { compact: true }),
    ])
    for (const view of [done.view, chat.view]) {
      expect(blocksOf(view).find(block => block.kind === 'text')).toMatchObject({ text: answer, program: null })
    }
    const readable = blocksOf(plain.view).find(block => block.kind === 'text')
    expect(readable?.text).toBe(answer)
    expect(readable?.program ?? null).toBeNull()
    expect((await client.sessions.search(id, { query: 'openui-live' })).hits).toEqual([])
    const query = '初始预算'
    const found = await client.sessions.search(id, { query })
    expect(found.hits).toHaveLength(1)
    const match = await locateHistoryHit(client.sessions, { sessionId: id, traceEpoch: found.traceEpoch, query }, found.hits[0], new AbortController().signal)
    expect(blocksOf(match.view)[0]).toMatchObject({ kind: 'text', text: answer, program: null })
  } finally {
    await server.close()
  }
}, 20_000)

test('real Pi with synthetic v1 producer: progressive rows, replay and inert Markdown from the new producer', async () => {
  const base = tempBase()
  put(`${agentDirOf(base)}/extensions/openui.ts`, openUIFixtureExtension(`${base}/next.json`))
  const server = await boot(base, { env: { BANGENT_PROVIDER: 'fake' } })
  try {
    const id = await server.session()
    for (const [prompt, reply, count] of [
      [budgetPrompt, budgetReply, 6], [ordinaryPrompt, budgetReply, 0],
      [itineraryPrompt, itineraryReply, 4], [discussionPrompt, budgetReply, 0],
    ] as const) {
      put(`${base}/next.json`, { text: reply, legacy: count !== 0 })
      const from = await server.snapshot(id)
      expect((await server.prompt(id, prompt)).status).toBe(200)
      const partial = new Set<number>()
      await follow(server, id, (view, record) => {
        const block = blocksOf(view).reverse().find(block => block.kind === 'text')
        if (block?.streaming && count) {
          expect(block.text).not.toContain('`')
          if (block.program) {partial.add(openUIRows(block.program, true)?.length ?? 0)}
        }
        return settled(view, record)
      }, { from })
      const snapshot = await server.snapshot(id)
      const original = snapshot.view.messages.at(-1)
      expect(original).toMatchObject({ role: 'assistant', content: [{ type: 'text', text: reply }] })
      const saved = blocksOf(snapshot.view).reverse()
      expect(saved.find(block => block.kind === 'user')?.text).toBe(prompt)
      const block = saved.find(block => block.kind === 'text')
      expect(block?.text).toBe(count ? reply.split('\n')[0] : reply)
      expect(!!block?.program).toBe(!!count)
      if (count) {
        expect(partial.has(2)).toBe(true)
        const rows = openUIRows(block?.program ?? '', false)
        expect(rows).toHaveLength(count)
        if (prompt === budgetPrompt) {
          const changes = new Map([['$budget', 8400], ['$people', 3]])
          expect(rows?.flatMap(item => item.kind === 'Text' ? [displayValue(item.value, changes)] : []))
            .toEqual(['住宿 · ¥3360', '交通与餐饮 · ¥5040', '人均 · ¥2800'])
        } else {
          expect(rows?.filter(item => item.kind === 'Checkbox')).toHaveLength(3)
        }
      } else {expect(partial.size).toBe(0)}
    }
    const client = createClient({ baseUrl: 'http://localhost', fetch: (input, init) => server.app.fetch(new Request(input, init)) })
    const query = 'Borough Market'
    const found = await client.sessions.search(id, { query })
    expect(found.hits).toHaveLength(1)
    const match = await locateHistoryHit(client.sessions, { sessionId: id, traceEpoch: found.traceEpoch, query }, found.hits[0], new AbortController().signal)
    const located = blocksOf(match.view)[0]
    expect(located).toMatchObject({ kind: 'text', text: itineraryReply.split('\n')[0] })
    expect(openUIRows(located.kind === 'text' ? located.program ?? '' : '', false)).toHaveLength(4)
    const code = await client.sessions.search(id, { query: 'Input($budget' })
    expect(code.hits).toHaveLength(2)
  } finally {
    await server.close()
  }
}, 30_000)

test('a calculated film duration reaches the rich reader alone; sharing and Markdown export retain the answer', async () => {
  const program = `root = Col([frames, clip])
$frames = 180
frames = Input($frames, "帧数", "number")
clip = Card([duration, rate])
duration = Title("片长 · " + @Format($frames / 24, 2) + " 秒")
rate = Text("每秒 24 帧")`
  const text = '每秒放映 24 帧，180 帧的片长为 7.50 秒。'
  expect(parseViewProgram(program.replace('Title(', 'Text('), 'rich')?.capability).toBe('rich')
  const base = tempBase()
  put(`${agentDirOf(base)}/extensions/openui.ts`, openUIFixtureExtension(`${base}/next.json`))
  put(`${base}/next.json`, { text, program })
  const server = await boot(base, { env: { BANGENT_PROVIDER: 'fake', BANGENT_MEMORY_IDLE_MS: '0' } })
  try {
    const id = await server.session()
    const fetch = (path: string, init: RequestInit) => server.app.fetch(new Request(`http://localhost${path}`, init))
    const client = createClient({ fetch, richViews: true })
    const from = await server.snapshot(id)
    await client.sessions.prompt(id, { text: '按 24 帧每秒估算这段 180 帧的胶片有多长？' })
    await follow(server, id, settled, { from })
    const { view } = await client.sessions.get(id, { compact: true, openUI: 2 })
    expect(view.messages.at(-1)).toMatchObject({ content: [{ text }], bangentView: { version: 2, program } })
    expect(view.currentAnswer?.values).toEqual([{ name: 'frames', value: 180 }])
    await client.sessions.setShared(id, true)
    const { markdown } = await readMarkdownExport(id, translator('zh'), new AbortController().signal, fetch)
    for (const output of [
      markdown, JSON.stringify(await client.shared.session(id)),
      ...await Promise.all(['trace=summary&compact=1', 'compact=1&openui=1', 'compact=1&openui=2', 'compact=1&openui=2&collections=1']
        .map(async query => (await server.request('GET', `${paths.session(id)}?${query}`)).text())),
    ]) {
      expect(output).toContain(text)
      expect(output).not.toMatch(/⟪|⟫|bangentView|currentAnswer|interactiveUnavailable|\$frames|Title\(|@Format/)
    }
  } finally {await server.close()}
}, 20_000)

test('the same natural request streams prose and can finish as either Markdown or a composed view', async () => {
  const base = tempBase()
  put(`${agentDirOf(base)}/extensions/openui.ts`, openUIFixtureExtension(`${base}/next.json`))
  const server = await boot(base, { env: { BANGENT_PROVIDER: 'fake' } })
  try {
    const id = await server.session()
    const client = createClient({ baseUrl: 'http://localhost', fetch: (input, init) => server.app.fetch(new Request(input, init)) })
    const text = '两人需要 200 克面粉。'
    const program = 'root = Col([qty, total])\n$count = 2\nqty = Input($count, "人数", "number")\ntotal = Text("面粉 " + $count * 100 + " 克")'
    for (const viewProgram of [program, undefined]) {
      put(`${base}/next.json`, { text, program: viewProgram, stream: true })
      const from = await client.sessions.get(id, { compact: true, openUI: 2 })
      expect((await server.prompt(id, '两个人做面条要多少面粉？')).status).toBe(200)
      let view = from.view
      let progressive = false
      for await (const { record } of client.sessions.events(id, from.cursor ?? '', { compact: true, openUI: 2, signal: AbortSignal.timeout(10_000) })) {
        view = applyRecord(view, record)
        const block = blocksOf(view).at(-1)
        if (block?.kind === 'text' && block.streaming) {
          expect(text.startsWith(block.text.trimEnd())).toBe(true)
          expect(block.viewProgram).toBeUndefined()
          progressive = true
        }
        if (settled(view, record)) {break}
      }
      expect(progressive).toBe(true)
      const snapshot = await client.sessions.get(id, { compact: true, openUI: 2 })
      for (const state of [view, snapshot.view]) {
        const block = blocksOf(state).reverse().find(item => item.kind === 'text')
        expect(block?.text).toBe(text)
        expect(block?.viewProgram).toBe(viewProgram)
        expect(block?.program).toBeUndefined()
      }
    }
  } finally {await server.close()}
}, 30_000)
