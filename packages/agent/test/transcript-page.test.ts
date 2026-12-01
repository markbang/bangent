import { describe, expect, test } from 'bun:test'
import type { AgentMessage, AssistantMessage, ToolResultMessage } from '@bangent/protocol'
import { pageStart } from '../src/sessions/transcript-page'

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

  test('never starts on a tool result, which cannot be shown without the call before it', () => {
    const messages: Array<AgentMessage> = [user('a'), call('call-1'), result('call-1'), result('call-2'), user('z')]
    expect(pageStart(messages, 5, 1)).toBe(4)
    expect(pageStart(messages, 3, 1)).toBe(1)
  })
})
