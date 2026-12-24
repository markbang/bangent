import { createSessionView, interactiveTurn } from '@bangent/sdk'
import type { AgentMessage, AssistantMessage, SessionSearchHit } from '@bangent/sdk'
import { expect, test } from 'bun:test'
import { compactPage } from '../../../packages/agent/src/sessions/transcript-page'
import { createTranscriptSearch } from '../../../packages/agent/src/sessions/transcript-search'
import { sharedSession } from '../../../packages/agent/src/sessions/shared-session'
import { budgetPrompt, budgetReply, discussionPrompt } from '../e2e/openui-fixtures'
import { locateHistoryHit } from '../src/chat/history-search'
import { openUIEnvelope } from '../src/chat/openui-envelope'
import { blocksOf } from '../src/chat/transcript'

const answer = budgetReply.split('\n')[0]
const partial = budgetReply.slice(0, budgetReply.lastIndexOf('@Ro') + 3)
const user = (content: string): AgentMessage => ({ role: 'user', timestamp: 1, content })
const assistant = (stopReason: AssistantMessage['stopReason'], ...parts: Array<string>): AssistantMessage => ({
  role: 'assistant', timestamp: 2, stopReason, content: parts.map(text => ({ type: 'text', text })),
})
const visible = (messages: Array<AgentMessage>, streaming?: AssistantMessage) => blocksOf({ ...createSessionView({ messages }), streaming: streaming ?? null })
  .flatMap(block => block.kind === 'text' ? [block.text] : block.kind === 'trace' ? block.items.flatMap(item => item.kind === 'message' ? [item.step.text] : []) : [])
const shared = (messages: Array<AgentMessage>) => sharedSession({ title: 'Test', title_manual: 1, pi_session_file: null }, createSessionView({ messages })).messages.at(-1)?.text

function search(messages: Array<AgentMessage>, query: string, view: 'compact' | 'summary' = 'compact') {
  const scan = createTranscriptSearch()
  const hits: Array<SessionSearchHit> = []
  let cursor: string | undefined
  do {
    const page = scan({ sessionId: 'test', epoch: 'current', traceEpoch: 'saved', messages }, { view, query, cursor })
    hits.push(...page.hits)
    cursor = page.next ?? undefined
  } while (cursor)
  return hits
}

test('a final-only compact page and paged search keep user intent beyond 32 tool pairs', () => {
  const tools: Array<AgentMessage> = []
  for (let i = 0; i < 32; i++) {
    const id = String(i)
    tools.push({ role: 'assistant', stopReason: 'toolUse', timestamp: 2, content: [{ type: 'toolCall', id, name: 'read', arguments: {} }] },
      { role: 'toolResult', timestamp: 3, toolCallId: id, toolName: 'read', content: [], isError: false })
  }
  for (const [prompt, active] of [[budgetPrompt, true], [discussionPrompt, false]] as const) {
    const history = [user(prompt), ...tools, assistant('aborted', partial)]
    const end = history.length - 1
    expect(interactiveTurn(history, end)).toBe(active)
    expect(visible(compactPage(history, end))).toEqual([active ? answer : partial])
    expect(search(history, 'root = Col')).toHaveLength(active ? 0 : 1)
    expect(search(history, '初始预算')).toHaveLength(1)
    const resumed = compactPage(history, end - 2, end)
    expect(visible(resumed, assistant('pending', partial))).toEqual([active ? answer : partial])
  }
})

test('a control fence can straddle text blocks without publishing a fragment on stop, during streaming or on replay', () => {
  for (let i = budgetReply.indexOf('```'); i < budgetReply.length; i++) {
    const parts = [budgetReply.slice(0, i), budgetReply.slice(i)]
    const messages = [user(budgetPrompt), assistant('aborted', ...parts)]
    expect(visible(messages)).toEqual([answer])
    expect(visible(compactPage(messages, 1))).toEqual([answer])
    expect(visible([user(budgetPrompt)], assistant('pending', ...parts))).toEqual([answer])
    expect(shared(messages)).toBe(answer)
    expect(search(messages, 'Col')).toHaveLength(0)
  }
  const source = budgetReply.slice(budgetReply.indexOf('```'))
  for (let i = 1; i < '```openui-live'.length; i++) {
    const slots = [user(budgetPrompt), assistant('aborted', answer, source.slice(0, i), source.slice(i))]
    expect(visible(slots)).toEqual([answer])
    expect(shared(slots)).toBe(answer)
    expect(search(slots, 'root = Col')).toHaveLength(0)
    const raw = `${answer}\n\n${'```openui-live'.slice(0, i)}`
    const parts = [raw.slice(0, -1), raw.slice(-1)]
    expect(visible([user(budgetPrompt), assistant('aborted', ...parts)])).toEqual([answer])
  }
})

test('a fresh slot can start an indented control fence, even split into individual characters', () => {
  const source = partial.slice(partial.indexOf('```'))
  const marker = '```openui-live'
  for (const indent of ['  ', ' ', '   ', '\t', '']) {
    const prefix = indent + marker
    for (let i = 0; i <= prefix.length; i++) {
      const parts = i === prefix.length ? [answer, indent + source]
        : [answer, prefix.slice(0, i), ...prefix.slice(i).split(''), source.slice(marker.length)]
      const messages = [user(budgetPrompt), assistant('aborted', ...parts)]
      expect(visible(messages)).toEqual([answer])
      expect(visible(compactPage(messages, 1))).toEqual([answer])
      expect(visible([user(budgetPrompt)], assistant('pending', ...parts))).toEqual([answer])
      expect(shared(messages)).toBe(answer)
      expect(search(messages, 'root = Col')).toHaveLength(0)
      expect(search(messages, '@Ro', 'summary')).toHaveLength(0)
      expect(search(messages, '初始预算')).toHaveLength(1)
    }
  }
})

test('ordinary fenced code split across slots stays verbatim and searchable when the prefix diverges', () => {
  for (const label of ['js', 'openui', 'openui-livX', '']) {
    const tag = '```' + label
    const body = '\nconst example = 42\n```'
    const head = 'Ordinary:\n\n'
    for (let i = 1; i < tag.length; i++) {
      const parts = [head + tag.slice(0, i), ...tag.slice(i, -1).split(''), tag.slice(-1) + body]
      const messages = [user(budgetPrompt), assistant('stop', ...parts)]
      expect(search(messages, 'example')).toHaveLength(1)
      expect(search(messages, 'example', 'summary')).toHaveLength(1)
      expect(search(messages, '```')).toHaveLength(i >= 3 ? 2 : 1)
      expect(visible(messages)).toEqual([head + tag + body])
      expect(shared(messages)).toBe(head + tag + body)
    }
  }
})

test('a split prefix at the last slot of a search batch does not decide the next batch prematurely', () => {
  for (const label of ['js', 'openui-live']) {
    const lead = Array.from({ length: 63 }, () => 'body\n')
    const messages = [user(budgetPrompt), assistant('aborted', ...lead, '`', '`', '`' + label + '\nexample\n```')]
    expect(search(messages, 'example')).toHaveLength(label === 'js' ? 1 : 0)
    expect(search(messages, 'body')).toHaveLength(63)
  }
  const markdown = [user(budgetPrompt), assistant('stop', 'Ordinary:\n\n`', '`', '`js\n', 'line\n'.repeat(70), '```')]
  expect(search(markdown, 'line')).toHaveLength(70)
  expect(search(markdown, '```')).toHaveLength(1)
  const sparse = [user(budgetPrompt), assistant('aborted', '```js\na\n```\n`', ...Array.from({ length: 130 }, () => ''), '``openui-live\nroot = Col')]
  expect(search(sparse, 'root = Col')).toHaveLength(0)
})

test('the visible slot and offset still locate a prose match after text blocks are combined', async () => {
  const query = '初始预算'
  const at = budgetReply.indexOf(query)
  const messages = [user(budgetPrompt), assistant('stop', budgetReply.slice(0, at), budgetReply.slice(at))]
  const hit = search(messages, query)[0]
  const location = await locateHistoryHit({
    history: async () => ({ messages: compactPage(messages, 0), before: null }),
    search: async () => {throw new Error('Unexpected search')},
  }, { sessionId: 'test', traceEpoch: 'saved', query }, hit, new AbortController().signal)
  const block = blocksOf(location.view, undefined, location.base).find(item => item.kind === 'text')
  const { messageId, messageSlot, range } = location.highlight
  expect(block?.id).toBe(`${messageId}:${messageSlot}`)
  expect(block?.text.slice(range.start, range.end)).toBe(query)
  expect(block?.program).toBe(openUIEnvelope(budgetReply, false)?.program)
})

test('after the fence search never resumes inside the program, even across a slot or hit limit', () => {
  const lead = 'find '.repeat(64).trimEnd()
  const parts = [lead + '\n\n```openui-live\n', ...Array.from({ length: 140 }, () => 'hidden\n')]
  const messages = [user(budgetPrompt), assistant('length', ...parts)]
  expect(search(messages, 'find')).toHaveLength(64)
  expect(search(messages, 'hidden')).toHaveLength(0)
  expect(search([user(discussionPrompt), assistant('stop', ...parts)], 'hidden')).toHaveLength(140)
})

test('ordinary Markdown fences in an interactive turn keep their closing delimiter and searchability', () => {
  for (const lang of ['openui', 'js', 'text', '']) {
    const raw = `Here:\n\n\`\`\`${lang}\nconst example = 42\n\`\`\``
    const messages = [user(budgetPrompt), assistant('stop', raw)]
    expect(openUIEnvelope(raw, false)).toBeNull()
    expect(visible(messages)).toEqual([raw])
    expect(shared(messages)).toBe(raw)
    expect(search(messages, '```')).toHaveLength(2)
    const split = raw.indexOf('```') + 2
    const slots = [user(budgetPrompt), assistant('stop', raw.slice(0, split), raw.slice(split))]
    expect(visible(slots).join('')).toBe(raw)
    expect(search(slots, 'example')).toHaveLength(1)
  }
})
