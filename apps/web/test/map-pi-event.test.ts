import { expect, test } from 'bun:test'
import { readUIMessageStream, type UIMessage, type UIMessageChunk } from 'ai'
import { initialPiMapState, mapPiEvent } from '../server/chat/map-pi-event'
import type { PiAssistantMessage, PiEvent } from '../server/chat/types'

const assistant = (stopReason: PiAssistantMessage['stopReason']): PiAssistantMessage => ({
  role: 'assistant',
  content: [],
  stopReason,
  timestamp: 0,
})

function mapAll(events: PiEvent[]): UIMessageChunk[] {
  let state = initialPiMapState('run')
  return events.flatMap((event) => {
    const result = mapPiEvent(state, event)
    state = result.state
    return result.chunks
  })
}

async function reconstruct(chunks: UIMessageChunk[]): Promise<UIMessage> {
  const stream = new ReadableStream<UIMessageChunk>({
    start(controller) {
      chunks.forEach((chunk) => controller.enqueue(chunk))
      controller.close()
    },
  })
  let last: UIMessage | undefined
  for await (const message of readUIMessageStream({ stream, terminateOnError: true })) last = message
  return last!
}

const update = (assistantMessageEvent: Extract<PiEvent, { type: 'message_update' }>['assistantMessageEvent']): PiEvent => ({
  type: 'message_update',
  assistantMessageEvent,
})

test('maps thinking, a tool round trip and a final answer into one assistant message', async () => {
  const toolCall = { type: 'toolCall' as const, id: 'call_1', name: 'bash', arguments: { command: 'ls' } }
  const events: PiEvent[] = [
    { type: 'agent_start' },
    { type: 'turn_start' },
    { type: 'message_start', message: assistant('pending') },
    update({ type: 'thinking_start', contentIndex: 0 }),
    update({ type: 'thinking_delta', contentIndex: 0, delta: 'list files' }),
    update({ type: 'thinking_end', contentIndex: 0, content: 'list files' }),
    update({ type: 'toolcall_start', contentIndex: 1, id: 'call_1', toolName: 'bash' }),
    update({ type: 'toolcall_delta', contentIndex: 1, delta: '{"command":"ls"}' }),
    update({ type: 'toolcall_end', contentIndex: 1, toolCall }),
    { type: 'message_end', message: assistant('toolUse') },
    { type: 'tool_execution_start', toolCallId: 'call_1', toolName: 'bash', args: { command: 'ls' } },
    { type: 'tool_execution_end', toolCallId: 'call_1', toolName: 'bash', result: { content: [{ type: 'text', text: 'a.txt' }] }, isError: false },
    { type: 'message_start', message: assistant('pending') },
    update({ type: 'text_start', contentIndex: 0 }),
    update({ type: 'text_delta', contentIndex: 0, delta: 'a.txt' }),
    update({ type: 'text_end', contentIndex: 0, content: 'a.txt' }),
    { type: 'message_end', message: assistant('stop') },
    { type: 'agent_end', messages: [], willRetry: false },
    { type: 'some_future_event' } as unknown as PiEvent,
    { type: 'agent_settled', aborted: false },
  ]

  const chunks = mapAll(events)
  expect(chunks.filter((chunk) => chunk.type === 'start')).toEqual([{ type: 'start', messageId: 'run-1' }])
  expect(chunks.at(-1)).toEqual({ type: 'finish', finishReason: 'stop' })

  const message = await reconstruct(chunks)
  expect(message.id).toBe('run-1')
  expect(message.parts).toEqual([
    { type: 'step-start' },
    expect.objectContaining({ type: 'reasoning', text: 'list files', state: 'done' }),
    expect.objectContaining({
      type: 'dynamic-tool',
      toolName: 'bash',
      toolCallId: 'call_1',
      state: 'output-available',
      input: { command: 'ls' },
      output: { content: [{ type: 'text', text: 'a.txt' }] },
    }),
    { type: 'step-start' },
    expect.objectContaining({ type: 'text', text: 'a.txt', state: 'done' }),
  ])
})

test('a failed tool becomes an output-error part with the tool text', async () => {
  const chunks = mapAll([
    { type: 'message_start', message: assistant('pending') },
    update({ type: 'toolcall_start', contentIndex: 0, id: 'call_2', toolName: 'bash' }),
    update({ type: 'toolcall_end', contentIndex: 0, toolCall: { type: 'toolCall', id: 'call_2', name: 'bash', arguments: {} } }),
    { type: 'message_end', message: assistant('toolUse') },
    { type: 'tool_execution_end', toolCallId: 'call_2', toolName: 'bash', result: { content: [{ type: 'text', text: 'exit 1' }] }, isError: true },
    { type: 'agent_settled', aborted: true },
  ])

  expect(chunks.at(-1)).toEqual({ type: 'finish', finishReason: 'interrupted' })
  const message = await reconstruct(chunks)
  expect(message.parts.at(-1)).toEqual(
    expect.objectContaining({ type: 'dynamic-tool', state: 'output-error', errorText: 'exit 1' }),
  )
})

test('a bridge approval dialog becomes one data-approval part with the run id; any other extension dialog maps to nothing', async () => {
  const approval = { approvalId: 'ap-1', argv: ['touch', 'a.txt'], cwd: '', command: 'touch a.txt' }
  const chunks = mapAll([
    { type: 'message_start', message: assistant('pending') },
    { type: 'message_end', message: assistant('toolUse') },
    { type: 'extension_ui_request', id: 'other', method: 'confirm', title: 'Something else?', message: 'no approval' },
    { type: 'extension_ui_request', id: 'ui-1', method: 'confirm', title: 'Run this command?', message: 'touch a.txt\napproval:ap-1', approval },
    { type: 'tool_execution_end', toolCallId: 'call_1', toolName: 'bash', result: { content: [{ type: 'text', text: 'approval_required: the user declined touch; nothing ran' }] }, isError: true },
    { type: 'agent_settled', aborted: false },
  ])
  const data = { runId: 'run', requestId: 'ui-1', approvalId: 'ap-1', question: 'Run this command?', command: 'touch a.txt' }
  expect(chunks.filter((chunk) => chunk.type.startsWith('data-'))).toEqual([{ type: 'data-approval', id: 'ui-1', data }])
  const message = await reconstruct(chunks.filter((chunk) => chunk.type !== 'tool-output-error'))
  expect(message.parts.filter((part) => part.type === 'data-approval')).toEqual([{ type: 'data-approval', id: 'ui-1', data }])
})
