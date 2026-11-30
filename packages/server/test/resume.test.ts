import { expect, test } from 'bun:test'
import type { AgentMessage } from '@bangent/protocol'
import { interruptedRun } from '../../agent/src/pi/resume'

const user = (text: string): AgentMessage => ({ role: 'user', content: text, timestamp: 0 })
const assistant = (stopReason: 'stop' | 'toolUse' | 'aborted' | 'error', calls: Array<string> = []): AgentMessage => ({
  role: 'assistant',
  content: [{ type: 'text', text: 'working' }, ...calls.map((id) => ({ type: 'toolCall' as const, id, name: 'bash', arguments: { command: id } }))],
  stopReason,
  timestamp: 0,
})
const result = (id: string): AgentMessage => ({ role: 'toolResult', toolCallId: id, toolName: 'bash', content: [], isError: false, timestamp: 0 })

test('what a stopped run left behind decides whether and how it is picked up', () => {
  expect(interruptedRun([])).toEqual({ resumable: false, pending: [] })
  expect(interruptedRun([user('go')])).toEqual({ resumable: true, pending: [] })
  expect(interruptedRun([user('go'), assistant('stop')])).toEqual({ resumable: false, pending: [] })
  expect(interruptedRun([user('go'), assistant('aborted', ['a'])])).toEqual({ resumable: false, pending: [] })
  expect(interruptedRun([user('go'), assistant('toolUse', ['a', 'b']), result('a')])).toEqual({ resumable: true, pending: [{ id: 'b', name: 'bash', arguments: { command: 'b' } }] })
  expect(interruptedRun([user('go'), assistant('toolUse', ['a']), result('a')])).toEqual({ resumable: true, pending: [] })
})
