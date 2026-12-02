import { describe, expect, test } from 'bun:test'
import type { AgentMessage, AssistantMessage, ToolResultMessage } from '@bangent/protocol'
import { compactMessage, pageStart } from '../src/sessions/transcript-page'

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
