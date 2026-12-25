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
  const client = createClient({ fetch: send }).sessions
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
  const chat = `${path}?compact=1&openui=2`
  const events = `${path}/events?compact=1&openui=2`
  expect(reads).toEqual([
    chat, `${path}?compact=1`, `${events} from host:3`, `${events} from host:4`,
    chat, `${events} from host:8`, chat, `${events} from host:8`,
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
