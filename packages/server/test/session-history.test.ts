import { afterEach, describe, expect, test } from 'bun:test'
import { foldedTranscript, formatCursor, messageCount, parseCursor, paths } from '@bangent/protocol'
import type { JsonObject, SessionHistory, SessionHistoryAfter, SessionSnapshot, TraceDetails, TraceHistory, TraceHistoryAfter, TraceSnapshot } from '@bangent/protocol'
import { boot, cleanup, follow, frames, settled, tempBase } from './helpers'
import type { Booted } from './helpers'

const servers: Array<Booted> = []

async function start(): Promise<Booted> {
  const server = await boot(tempBase())
  servers.push(server)
  return server
}

afterEach(async () => {
  for (const server of servers.splice(0)) {await server.close()}
  cleanup()
})

/** Two prompts whose replies echo them: each message larger than a page, so every page holds one. */
async function longSession(server: Booted): Promise<string> {
  const id = await server.session()
  for (let at = 0; at < 2; at++) {
    await server.prompt(id, `${'x'.repeat(150_000)} [[echo]]`)
    await follow(server, id, settled, { from: await server.snapshot(id) })
  }
  return id
}

const page = (server: Booted, id: string, before: string) =>
  server.call<SessionHistory>('GET', `/api/sessions/${id}/history?before=${encodeURIComponent(before)}`)

describe('a long transcript arrives a page at a time', () => {
  test('the snapshot carries the newest page, and each older page follows its cursor', async () => {
    const server = await start()
    const id = await longSession(server)
    const snapshot = await server.snapshot(id)
    expect(snapshot.history.before).not.toBeNull()

    const pages: Array<SessionHistory> = []
    let before = snapshot.history.before
    while (before !== null) {
      const answer = await page(server, id, before)
      expect(answer.status).toBe(200)
      expect(answer.body.messages.length).toBeGreaterThan(0)
      expect(answer.body.messages[0].role).not.toBe('toolResult')
      pages.push(answer.body)
      before = answer.body.before
    }

    const all = [...pages.reverse().flatMap((page) => page.messages), ...snapshot.view.messages]
    expect(all).toHaveLength(5)
    expect(all.flatMap((message) => (message.role === 'system' ? [] : [message.role]))).toEqual(['user', 'assistant', 'user', 'assistant'])
    expect(all.some((message) => message.role === 'system')).toBe(true)
    expect(snapshot.view.messages.length).toBeLessThan(all.length)
  }, 120_000)

  test('pages read forward from a cursor reach the newest message, in order, never starting on a tool result', async () => {
    const server = await start()
    const id = await longSession(server)
    await server.prompt(id, '[[bash: echo forward]]')
    await follow(server, id, settled, { from: await server.snapshot(id) })
    const full = await server.call<SessionSnapshot>('GET', `/api/sessions/${id}`)
    const epoch = parseCursor(full.body.cursor ?? '')?.epoch
    if (!epoch) {throw new Error('The snapshot has no cursor')}
    const tail = full.body.view.messages
    const total = (parseCursor(full.body.history.before ?? '')?.seq ?? 0) + tail.length

    const read: Array<unknown> = []
    let after: string | null = formatCursor({ epoch, seq: 0 })
    let pages = 0
    while (after !== null) {
      const answer: { status: number; body: SessionHistoryAfter } = await server.call<SessionHistoryAfter>('GET', `/api/sessions/${id}/history?after=${encodeURIComponent(after)}`)
      expect(answer.status).toBe(200)
      expect(answer.body.messages.length).toBeGreaterThan(0)
      expect(answer.body.messages[0].role).not.toBe('toolResult')
      read.push(...answer.body.messages)
      after = answer.body.after
      pages++
    }
    expect(pages).toBeGreaterThan(1)
    expect(read).toHaveLength(total)
    expect(read.slice(-tail.length)).toEqual(tail)

    const stale = await server.call('GET', `/api/sessions/${id}/history?after=${encodeURIComponent(formatCursor({ epoch: 'other', seq: 0 }))}`)
    expect(stale.status).toBe(409)
  }, 120_000)

  test('summary pages read forward from a revision cursor reach the newest message, in order', async () => {
    const server = await start()
    const id = await longSession(server)
    const url = paths.session(id)
    const snapshot = await server.call<TraceSnapshot>('GET', `${url}?trace=summary`)
    const tail = snapshot.body.view.messages
    const total = (parseCursor(snapshot.body.history.before ?? '')?.seq ?? 0) + tail.length
    const read: Array<unknown> = []
    let after: string | null = formatCursor({ epoch: snapshot.body.traceEpoch, seq: 0 })
    while (after !== null) {
      expect(parseCursor(after)?.epoch).toBe(snapshot.body.traceEpoch)
      const answer: { status: number; body: TraceHistoryAfter } = await server.call<TraceHistoryAfter>('GET', `${url}/history?trace=summary&after=${encodeURIComponent(after)}`)
      expect(answer.status).toBe(200)
      expect(answer.body.messages.length).toBeGreaterThan(0)
      read.push(...answer.body.messages)
      after = answer.body.after
    }
    expect(read).toHaveLength(total)
    expect(read.slice(-tail.length)).toEqual(tail)
    const hostEpoch = parseCursor(snapshot.body.cursor ?? '')?.epoch ?? ''
    expect((await server.request('GET', `${url}/history?trace=summary&after=${encodeURIComponent(formatCursor({ epoch: hostEpoch, seq: 0 }))}`)).status).toBe(409)
  }, 120_000)

  test('a short transcript arrives whole', async () => {
    const server = await start()
    const id = await server.session()
    expect((await server.snapshot(id)).history.before).toBeNull()
  }, 30_000)

  test('a folded Web page omits the process and lets its reader request exactly one turn', async () => {
    const server = await start()
    const id = await server.session()
    const url = paths.session(id)
    for (const prompt of ['[[bash: echo detail && exit 1]]', 'later [[echo]]']) {
      const from = await server.snapshot(id)
      await server.prompt(id, prompt)
      await follow(server, id, settled, { from })
    }
    const headers = { accept: foldedTranscript }
    const snapshot = await server.request('GET', `${url}?compact=1&openui=2`, undefined, headers)
    const wire = await snapshot.text()
    expect(wire).not.toContain('Running the command.')
    expect(wire).not.toContain('toolCallId')
    expect(wire).not.toContain('toolsAdded')
    const { view }: SessionSnapshot = JSON.parse(wire)
    const reply = view.messages.find(message => message.role === 'assistant')
    if (reply?.role !== 'assistant' || !reply.folded) {throw new Error('Missing folded process')}
    expect(reply.content).toMatchObject([{ type: 'text', text: expect.stringContaining('Tool said:') }])
    expect(reply.folded).toMatchObject({ messageCount: 1, toolCount: 1, failures: 1 })
    const { from, end, epoch, traceEpoch } = reply.folded
    const cursor = (seq: number) => encodeURIComponent(formatCursor({ epoch, seq }))
    const history = `${url}/history?compact=1&openui=2`
    const before = await server.request('GET', `${history}&before=${cursor(end)}`, undefined, headers)
    const page: SessionHistory = await before.json()
    expect(messageCount(page.messages)).toBe(end)
    expect(page.messages.at(-1)).toEqual(reply)
    const restored = await server.request('GET', `${history}&after=${cursor(end - 1)}`, undefined, headers)
    const forward: SessionHistoryAfter = await restored.json()
    expect(forward.start).toBe(from)
    expect(forward.messages[0]).toEqual(reply)
    const range = `${history}&after=${cursor(from)}&end=${end}`
    const detail = await server.call<SessionHistoryAfter>('GET', `${range}&traceEpoch=${traceEpoch}`)
    expect(detail.body.after).toBeNull()
    expect(detail.body.messages).toHaveLength(end - from)
    expect(JSON.stringify(detail.body.messages)).toContain('Running the command.')
    expect(detail.body.messages.find(message => message.role === 'toolResult')).toMatchObject({ outputDeferred: true, content: [] })
    expect((await server.request('GET', `${range}&traceEpoch=stale`)).status).toBe(409)
  }, 30_000)

  test('compact history keeps the tool status and loads the original output from its own session', async () => {
    const server = await start()
    const id = await server.session()
    const from = await server.snapshot(id)
    await server.prompt(id, '[[bash: echo detail && exit 1]]')
    await follow(server, id, settled, { from })
    const full = await server.snapshot(id)
    const result = full.view.messages.find((entry) => entry.role === 'toolResult')
    if (!result) {throw new Error('The test tool did not produce a result.')}
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('detail')

    const url = paths.session(id)
    const compact = await server.call<SessionSnapshot>('GET', `${url}?compact=1`)
    expect(compact.status).toBe(200)
    const stub = compact.body.view.messages.find((entry) => entry.role === 'toolResult')
    expect(stub).toMatchObject({ toolCallId: result.toolCallId, isError: true, content: [], outputDeferred: true })
    const cursor = parseCursor(full.cursor ?? '')
    if (!cursor) {throw new Error('The test session did not have an event cursor.')}
    const end = formatCursor({ epoch: cursor.epoch, seq: full.view.messages.length })
    const history = await server.call<SessionHistory>('GET', `${url}/history?before=${encodeURIComponent(end)}&compact=1`)
    expect(history.status).toBe(200)
    expect(history.body.messages.find((entry) => entry.role === 'toolResult')).toEqual(stub)
    expect((await server.call('GET', paths.toolResult(id, result.toolCallId))).body).toMatchObject({ content: result.content })
    const other = await server.session()
    expect((await server.request('GET', paths.toolResult(other, result.toolCallId))).status).toBe(404)
  }, 30_000)

  test('summary mode opens on the newest page and backfills every earlier message in order', async () => {
    const server = await start()
    const id = await longSession(server)
    const url = paths.session(id)
    const snapshot = await server.call<TraceSnapshot>('GET', `${url}?trace=summary`)
    expect(snapshot.status).toBe(200)
    expect(snapshot.body.history.before).not.toBeNull()
    expect(snapshot.body.view.messages.at(-1)?.role).toBe('assistant')

    const messages = [...snapshot.body.view.messages]
    let before = snapshot.body.history.before
    while (before !== null) {
      expect(parseCursor(before)?.epoch).toBe(snapshot.body.traceEpoch)
      const older = await server.call<TraceHistory>('GET', `${url}/history?trace=summary&before=${encodeURIComponent(before)}`)
      expect(older.status).toBe(200)
      expect(older.body.messages.length).toBeGreaterThan(0)
      expect(older.body.before).not.toBe(before)
      messages.unshift(...older.body.messages)
      before = older.body.before
    }
    expect(messages.map((message) => message.role)).toEqual(['system', 'user', 'assistant', 'user', 'assistant'])
  }, 120_000)

  test('summary streams and snapshots keep the reply and call status but defer tool details and output', async () => {
    const server = await start()
    const id = await server.session()
    const url = paths.session(id)
    const command = 'printf deferred; exit 1'
    const initial = (await server.call<TraceSnapshot>('GET', `${url}?trace=summary`)).body
    await server.prompt(id, `[[bash: ${command}]]`)

    const events = (cursor: string) => server.app.fetch(new Request(`http://localhost${url}/events?trace=summary`, {
      headers: { 'last-event-id': cursor },
      signal: AbortSignal.timeout(15_000),
    }))
    const records: Array<JsonObject> = []
    for await (const { record } of frames<JsonObject>(await events(initial.cursor ?? ''))) {
      records.push(record)
      if (record.type === 'agent_settled') {break}
    }
    expect(records.at(-1)?.type).toBe('agent_settled')
    expect(records.find((record) => record.type === 'tool_execution_start')?.args).toEqual({})
    expect(records.find((record) => record.type === 'tool_execution_end')).toMatchObject({ isError: true })
    expect(records.find((record) => record.type === 'tool_execution_end')?.result).toBeUndefined()
    expect(records).not.toContainEqual(expect.objectContaining({ type: 'tool_execution_update' }))
    expect(records).not.toContainEqual(expect.objectContaining({
      type: 'message_update', assistantMessageEvent: expect.objectContaining({ type: 'toolcall_delta' }),
    }))

    const snapshot = await server.call<TraceSnapshot>('GET', `${url}?trace=summary`)
    expect(snapshot.status).toBe(200)
    expect(snapshot.body.history.before).toBeNull()
    const { messages } = snapshot.body.view
    const result = messages.find((entry) => entry.role === 'toolResult')
    if (!result) {throw new Error('The test tool did not produce a result.')}
    expect(result).toMatchObject({ content: [], isError: true, outputDeferred: true })
    const content = [
      { type: 'text', text: 'Running the command.', contentIndex: 0 },
      { type: 'traceSummary', contentIndex: 1, endIndex: 2, calls: [result.toolCallId], thoughts: 0 },
    ]
    expect(records).toContainEqual(expect.objectContaining({ type: 'message_end', message: expect.objectContaining({ role: 'assistant', content }) }))
    expect(records).toContainEqual(expect.objectContaining({ type: 'message_end', message: result }))
    expect(messages).toContainEqual(expect.objectContaining({ role: 'assistant', content }))
    expect(messages.at(-1)).toMatchObject({ role: 'assistant', content: [{ type: 'text', text: expect.stringContaining('Tool said:') }] })

    const from = formatCursor({ epoch: snapshot.body.traceEpoch, seq: 0 })
    const details = `${url}/trace?from=${encodeURIComponent(from)}&end=${messages.length}`
    const unfolded = await server.call<TraceDetails>('GET', details)
    expect(unfolded.status).toBe(200)
    expect(unfolded.body).toEqual({
      assistants: [{ index: 2, content: [{ type: 'toolCall', contentIndex: 1, id: result.toolCallId, name: 'bash', arguments: { command } }] }],
      next: null,
    })
    expect((await server.call('GET', paths.toolResult(id, result.toolCallId))).body).toMatchObject({
      content: [{ type: 'text', text: expect.stringContaining('deferred') }],
    })

    expect((await server.request('POST', `${url}/bash`, { command: 'printf new-entry' })).status).toBe(202)
    const replacements: Array<JsonObject> = []
    for await (const { record } of frames<JsonObject>(await events(snapshot.body.cursor ?? ''))) {replacements.push(record)}
    expect(replacements.at(-1)).toEqual({ type: 'bangent_reset' })
    expect((await server.request('GET', details)).status).toBe(409)
    const before = formatCursor({ epoch: snapshot.body.traceEpoch, seq: messages.length })
    expect((await server.request('GET', `${url}/history?trace=summary&before=${encodeURIComponent(before)}`)).status).toBe(409)
  }, 30_000)

  test('a cursor it cannot continue is refused, and a malformed one too', async () => {
    const server = await start()
    const id = await server.session()
    expect((await server.request('GET', `/api/sessions/${id}/history`)).status).toBe(400)
    expect((await server.request('GET', `/api/sessions/${id}/history?before=nonsense`)).status).toBe(400)
    const stale = await page(server, id, formatCursor({ epoch: 'f'.repeat(32), seq: 0 }))
    expect(stale.status).toBe(409)
    expect(stale.body).toMatchObject({ error: { code: 'stale-cursor' } })
  }, 30_000)
})
