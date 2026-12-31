import { describe, expect, test } from 'bun:test'
import { createSessionView, messageCount } from '@bangent/protocol'
import type { AgentMessage, AssistantMessage, ToolResultMessage } from '@bangent/protocol'
import { foldedPage } from '../src/sessions/folded-page'
import { compactMessage, compactPage, pageStart, snapshotStart } from '../src/sessions/transcript-page'

const user = (text: string): AgentMessage => ({ role: 'user', content: text, timestamp: 0 })

const call = (id: string): AssistantMessage => ({
  role: 'assistant',
  content: [{ type: 'toolCall', id, name: 'read', arguments: {} }],
  stopReason: 'toolUse',
  timestamp: 0,
})

const result = (toolCallId: string): ToolResultMessage => ({ role: 'toolResult', toolCallId, toolName: 'read', content: [], isError: false, timestamp: 0 })

describe('one page of a transcript', () => {
  test('holds as many of the messages before it as fit the budget, newest first', () => {
    const messages = [user('a'.repeat(400)), user('b'.repeat(400)), user('c'.repeat(400))]
    expect(pageStart(messages, 3, 900)).toBe(1)
    expect(pageStart(messages, 3, 400)).toBe(2)
    expect(pageStart(messages, 3, 1)).toBe(2)
  })

  test('compact entry bounds short turns without splitting calls or limiting history', () => {
    const messages = Array.from({ length: 40 }, (_, i) => [user(`${i}`), call(`${i}`), result(`${i}`)]).flat()
    const start = snapshotStart(messages, true)
    expect(messages[start]).toEqual(user('24'))
    expect(pageStart(messages, start, undefined, true)).toBe(0)
    expect(snapshotStart(messages, false)).toBe(0)
  })

  test('a hundred tool rounds cost one summary, with the answer, original slot and usage intact', () => {
    const usage = { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }
    const messages: Array<AgentMessage> = [user('question')]
    for (let at = 0; at < 100; at++) {
      const tool = call(String(at))
      tool.usage = usage
      tool.content.unshift({ type: 'thinking', thinking: 'hidden thought' }, { type: 'text', text: 'hidden'.repeat(1000) })
      messages.push(tool, result(String(at)))
    }
    messages.push({ role: 'assistant', timestamp: 1, usage, stopReason: 'stop', content: [
      { type: 'thinking', thinking: 'last thought' }, { type: 'text', text: 'answer' },
    ] })
    const view = createSessionView({ messages })
    const source = { view, epoch: 'host', traceEpoch: 'revision', readPage: (v: typeof view, start: number, end: number) => compactPage(v.messages, start, end) }
    const page = foldedPage(source, 'snapshot', messages.length)
    expect(page.start).toBe(0)
    expect(page.messages).toHaveLength(2)
    expect(messageCount(page.messages)).toBe(messages.length)
    expect(page.messages[1]).toMatchObject({
      folded: { toolCount: 100, thoughtCount: 101, messageCount: 100, failures: 0, answer: 201, slot: 1 },
      content: [{ type: 'text', text: 'answer' }], usage: { totalTokens: 303, output: 202 },
    })
    expect(JSON.stringify(page.messages).length).toBeLessThan(1000)
    expect(usage.totalTokens).toBe(3)
  })

  test('folded edits retain only the last three successful targets in call order, not result order or output', () => {
    const batch = call('batch')
    batch.content = Array.from({ length: 6 }, (_, index) => ({
      type: 'toolCall', name: 'edit', id: String(index), arguments: { path: `dir/${index}`, edits: ['private input'] },
    }))
    const messages = [batch, ...['3', '4', '1', '0', '2'].map(id => ({
      ...result(id), toolName: 'edit', isError: id === '3', details: { patch: 'private output' },
    }))]
    const view = createSessionView({ messages })
    const page = foldedPage({ view, epoch: 'host', traceEpoch: 'revision', readPage: (v, start, end) => compactPage(v.messages, start, end) }, 'snapshot', messages.length)
    expect(page.messages[0]).toMatchObject({ folded: { failures: 2, edits: {
      total: 4, recent: ['1', '2', '4'].map(id => ({ id, path: `dir/${id}` })),
    } } })
    expect(JSON.stringify(page)).not.toContain('private')
  })

  test('a running batch retains the calls needed by live events, not earlier work', () => {
    const messages = [user('question'), call('old'), result('old'), call('running')]
    const view = { ...createSessionView({ messages }), running: true }
    const page = foldedPage({ view, epoch: 'host', traceEpoch: 'revision', readPage: (v, start, end) => compactPage(v.messages, start, end) }, 'snapshot', messages.length)
    expect(page.messages[1]).toMatchObject({ folded: { toolCount: 1, failures: 0 }, content: [] })
    expect(page.messages[2]).toEqual(call('running'))
    expect(messageCount(page.messages)).toBe(4)
  })

  test('always holds one message, however large', () => {
    expect(pageStart([user('a'.repeat(10_000))], 1, 100)).toBe(0)
  })

  test('compact pages budget for text and tool status without counting the original tool payloads', () => {
    const finished = { ...result('call-1'), content: [{ type: 'text' as const, text: 'x'.repeat(400_000) }], details: { diff: 'y'.repeat(400_000) }, isError: true }
    const tool = { ...call('call-1'), content: [{ type: 'toolCall' as const, id: 'call-1', name: 'read', arguments: { path: 'example.txt', input: 'z'.repeat(400_000) } }] }
    const messages = [user('question'), tool, finished, user('next question')]
    expect(pageStart(messages, 4)).toBe(3)
    expect(pageStart(messages, 4, undefined, true)).toBe(0)
    const page = messages.map(compactMessage)
    expect(JSON.stringify(page).length).toBeLessThan(1000)
    expect(page[1]).toMatchObject({ content: [{ id: 'call-1', arguments: { path: 'example.txt' } }] })
    expect(page[2]).toEqual({ ...result('call-1'), isError: true, outputDeferred: true })
    expect(finished.content[0].text).toHaveLength(400_000)
  })

  test('never starts on a tool result, which cannot be shown without the call before it', () => {
    const messages: Array<AgentMessage> = [user('a'), call('call-1'), result('call-1'), result('call-2'), user('z')]
    expect(pageStart(messages, 5, 1)).toBe(4)
    expect(pageStart(messages, 3, 1)).toBe(1)
  })
})
