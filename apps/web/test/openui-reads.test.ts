import { expect, test } from 'bun:test'
import { createClient, createSessionView } from '@bangent/sdk'
import type { AgentMessage, AssistantMessage, SessionSnapshot } from '@bangent/sdk'
import { budgetReply, discussionPrompt } from '../e2e/openui-fixtures'
import { openUIRows } from '../src/chat/openui-program'
import { readMarkdownExport } from '../src/chat/read-markdown-export'
import { blocksOf } from '../src/chat/transcript'
import { createSessionSync } from '../src/chat/use-session'
import { translator } from '../src/i18n/translate'

const path = '/api/sessions/chat'
const prose = budgetReply.split('\n')[0]
const assistant = (text: string): AssistantMessage => ({ role: 'assistant', content: [{ type: 'text', text }], stopReason: 'stop', timestamp: 1 })

function snapshot(interactive: boolean, cursor: string): SessionSnapshot {
  const messages: Array<AgentMessage> = [
    { ...assistant(interactive ? budgetReply : prose), interactiveReply: true },
    { role: 'user', timestamp: 2, content: discussionPrompt },
    assistant(budgetReply),
  ]
  return {
    session: { id: 'chat', title: 'Budget', project: '.', cwd: '/workspace' }, draft: '',
    cursor, traceEpoch: 'r1', history: { before: null }, view: createSessionView({ messages, host: { status: 'running' } }),
  }
}

const read = (message: AssistantMessage) => blocksOf(createSessionView({ messages: [message], host: { status: 'running' } }))

test('an interrupted editor explicitly falls back to the readable answer, without interpreting ordinary replies', () => {
  const text = 'Materials can be grouped by colour.'
  const reply = { ...assistant(text), interactiveReply: false, interactiveUnavailable: true as const }
  expect(read({ ...reply, stopReason: 'aborted' }).map(block => 'text' in block && block.text)).toEqual([
    text, 'The editor is unavailable. You can reply in text.', 'Stopped.',
  ])
  expect(read({ ...reply, content: [] })).toMatchObject([{ kind: 'note', text: 'No readable answer. Please try again.' }])
  expect(read(assistant(text))).toMatchObject([{ kind: 'text', text }])
})

test('the chat opts in again on reconnect, reset and reopen; concurrent export keeps only the explicit code example', async () => {
  let streams = 0
  const reads: Array<string> = []
  const send = async (url: string, init: RequestInit) => {
    const cursor = new Headers(init.headers).get('last-event-id')
    reads.push(cursor ? `${url} from ${cursor}` : url)
    if (cursor) {
      streams++
      if (streams === 1) {return new Response('id: host:4\ndata: {"type":"bangent_host","status":"running"}\n\n')}
      if (streams === 2) {return new Response('data: {"type":"bangent_reset"}\n\n')}
      return new Response('')
    }
    const interactive = new URL(url, 'https://example.test').searchParams.get('openui') === '2'
    return Response.json(snapshot(interactive, streams === 0 ? 'host:3' : 'host:8'))
  }
  const client = createClient({ fetch: send, collections: true }).sessions
  const visit = async () => {
    const abort = new AbortController()
    const sync = createSessionSync({
      sessionId: 'chat', client, signal: abort.signal, onLoad: () => {}, onMoved: () => {},
      wait: async () => {
        if (streams !== 1) {abort.abort()}
        return !abort.signal.aborted
      },
    })
    await sync.start()
    const replies = blocksOf(sync.current().view).filter(block => block.kind === 'text')
    expect(replies.map(reply => reply.text)).toEqual([prose, budgetReply])
    expect(openUIRows(replies[0].program ?? '', false)).toHaveLength(6)
    expect(replies[1].program).toBeUndefined()
  }
  const [, file] = await Promise.all([visit(), readMarkdownExport('chat', translator('en'), new AbortController().signal, send)])
  expect(file.markdown.split(prose)).toHaveLength(3)
  expect(file.markdown).toContain(budgetReply)
  expect(file.markdown.match(/Input\(\$budget/g)).toHaveLength(1)
  await visit()
  const chat = `${path}?compact=1&openui=2&collections=1`
  const events = `${path}/events?compact=1&openui=2&collections=1`
  expect(reads).toEqual([
    chat, `${path}?compact=1`, `${events} from host:3`, `${events} from host:4`,
    chat, `${events} from host:8`, chat, `${events} from host:8`,
  ])
})

test('the stream updates and clears the current version without changing the historical answer', async () => {
  const original = snapshot(false, 'host:1')
  const program = 'root = Col([when])\n$time = "09:00"\nwhen = Input($time, "Start", "text")'
  const current = { id: 'first', revision: 'r1', program, values: [{ name: 'time', value: '10:30' }] }
  original.view.messages = [{ ...assistant('Start at 09:00'), bangentView: { version: 2, id: 'first', program } }]
  const client = createClient({ fetch: async url => {
    if (!url.includes('/events')) {return Response.json(original)}
    return new Response([current, null].map((currentAnswer, i) =>
      `id: host:${i + 2}\ndata: ${JSON.stringify({ type: 'bangent_answer', currentAnswer })}\n\n`).join(''))
  } }).sessions
  const abort = new AbortController()
  const seen: Array<string> = []
  const sync = createSessionSync({ sessionId: 'chat', client, signal: abort.signal, onMoved: () => {},
    onLoad: load => {
      if (load.status !== 'ready') {return}
      const { currentAnswer } = load.view
      if (currentAnswer) {seen.push(String(currentAnswer.values[0].value))}
      else if (seen.length) {abort.abort()}
    }, wait: async () => {abort.abort(); return false} })
  await sync.start()
  expect(seen).toContain('10:30')
  expect(sync.current().view.currentAnswer).toBeUndefined()
  expect(blocksOf(sync.current().view)[0]).toMatchObject({ kind: 'text', text: 'Start at 09:00', answerId: 'first' })
})

test('versioned edits fail closed on old servers and never ride a queued prompt', async () => {
  const sent: Array<{ url: string; body: unknown }> = []
  const api = createClient({ fetch: async (url, init) => {
    const body = JSON.parse(String(init.body))
    sent.push({ url, body })
    return body.behavior === 'answerEdit' ? Response.json({ error: { code: 'invalid-body', message: 'Unknown mode' } }, { status: 400 }) : Response.json({})
  } }).sessions
  const base = { id: 'draft', revision: 'v1' }
  const answerEdit = { ...base, changes: [{ name: 'time', value: '10:30' }] }
  const edit = { requestId: 'send', text: 'ordinary', answerEdit }
  await expect(api.prompt('chat', edit)).rejects.toThrow('Unknown mode')
  expect(() => api.prompt('chat', { ...edit, behavior: 'followUp' })).toThrow()
  const draftBase = 'a'.repeat(64)
  await expect(api.prompt('chat', { ...edit, draftBase })).rejects.toThrow('Unknown mode')
  expect(() => api.prompt('chat', { text: 'ordinary', draftBase })).toThrow()
  expect(() => api.prompt('chat', { text: 'no id', answerEdit })).toThrow()
  await api.prompt('chat', { text: 'ordinary' })
  await api.changeAnswer('chat', { ...base, action: 'accept', requestId: 'apply', proposalId: 'proposal' })
  await api.changeAnswer('chat', { ...base, action: 'undo', requestId: 'undo', undoId: 'previous' })
  expect(sent).toEqual([
    { url: `${path}/prompt`, body: { ...edit, behavior: 'answerEdit' } },
    { url: `${path}/prompt`, body: { ...edit, draftBase, behavior: 'answerEdit' } },
    { url: `${path}/prompt`, body: { text: 'ordinary' } },
    { url: `${path}/answer`, body: { ...base, action: 'accept', requestId: 'apply', proposalId: 'proposal' } },
    { url: `${path}/answer`, body: { ...base, action: 'undo', requestId: 'undo', undoId: 'previous' } },
  ])
})

test('the SDK never infers a capability from another read or adds it to full reads, writes or shared sessions', async () => {
  const reads: Array<string> = []
  const client = createClient({ fetch: async (url, init) => {
    reads.push(`${init.method ?? 'GET'} ${url}`)
    return url.includes('/events') ? new Response('') : Response.json({})
  } })
  const { sessions } = client
  const compact = { compact: true }
  const full = { openUI: true }
  await Promise.all([sessions.get('chat', { ...compact, openUI: true }), sessions.get('chat', compact)])
  await sessions.get('chat', { openUI: 2 })
  await sessions.history('chat', 'h:2', { ...compact, openUI: 2 })
  await sessions.history('chat', 'h:2', compact)
  await sessions.historyAfter('chat', 'h:1', compact)
  await sessions.events('chat', 'h:1', compact).next()
  await sessions.get('chat', full)
  await sessions.history('chat', 'h:2', full)
  await sessions.historyAfter('chat', 'h:1', full)
  await sessions.events('chat', 'h:1', full).next()
  await sessions.search('chat', { view: 'compact', query: 'budget' })
  await sessions.prompt('chat', { text: discussionPrompt })
  await client.shared.session('chat')
  expect(reads).toEqual([
    `GET ${path}?compact=1&openui=1`, `GET ${path}?compact=1`,
    `GET ${path}`, `GET ${path}/history?before=h%3A2&compact=1&openui=2`,
    `GET ${path}/history?before=h%3A2&compact=1`, `GET ${path}/history?after=h%3A1&compact=1`, `GET ${path}/events?compact=1`,
    `GET ${path}`, `GET ${path}/history?before=h%3A2`, `GET ${path}/history?after=h%3A1`, `GET ${path}/events`,
    `POST ${path}/search`, `POST ${path}/prompt`, 'GET /api/shared/sessions/chat',
  ])
})
