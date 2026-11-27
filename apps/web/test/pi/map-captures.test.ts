import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { FinishReason } from 'ai'
import type { PiAssistantMessage, PiEvent, PiToolResultMessage } from '../../server/chat/types'
import { mapPrompt } from './helpers'

const captures = join(import.meta.dir, '../../../../docs/spikes/pi-rpc')

/** The settled prompts of one capture: Pi's stdout events from a prompt to its `agent_settled`, within one Pi process. */
function settledPrompts(file: string): PiEvent[][] {
  const prompts: PiEvent[][] = []
  let current: PiEvent[] = []
  for (const line of readFileSync(join(captures, file), 'utf8').split('\n').filter(Boolean)) {
    const entry = JSON.parse(line) as { dir: string; raw: Record<string, unknown> }
    if (entry.dir === 'harness' && 'exit' in entry.raw) current = []
    if (entry.dir !== 'out' || entry.raw.type === 'response' || entry.raw.type === 'extension_ui_request') continue
    current.push(entry.raw as PiEvent)
    if (entry.raw.type === 'agent_settled') {
      prompts.push(current)
      current = []
    }
  }
  return prompts
}

/**
 * The parts Pi's own record of the prompt implies: its assistant messages and tool results from `agent_end.messages`.
 * An assistant message with no content (an abort's zero-length turn, a provider error) streams a step with nothing in it,
 * which the rebuilt UIMessage never shows.
 */
function expectedParts(events: PiEvent[]): unknown[] {
  const end = events.find((event) => event.type === 'agent_end') as Extract<PiEvent, { type: 'agent_end' }>
  const user = events.filter((event) => event.type === 'message_end' && event.message.role === 'user').at(-1) as Extract<PiEvent, { type: 'message_end' }>
  const from = end.messages.map((m) => m.role === 'user' && m.timestamp === user.message.timestamp).lastIndexOf(true)
  const messages = end.messages.slice(from + 1)
  const results = new Map(messages.filter((m): m is PiToolResultMessage => m.role === 'toolResult').map((m) => [m.toolCallId, m]))
  return messages
    .filter((m): m is PiAssistantMessage => m.role === 'assistant' && (m as PiAssistantMessage).content.length > 0)
    .flatMap((message) => [
      { type: 'step-start' },
      ...message.content.map((block) => {
        if (block.type === 'text') return { type: 'text', text: block.text }
        if (block.type === 'thinking') return { type: 'reasoning', text: block.thinking }
        const result = results.get(block.id)!
        return result.isError
          ? { type: 'dynamic-tool', toolCallId: block.id, toolName: block.name, input: block.arguments, errorText: result.content.map((c) => ('text' in c ? c.text : '')).join('\n') }
          : { type: 'dynamic-tool', toolCallId: block.id, toolName: block.name, input: block.arguments, output: { content: result.content } }
      }),
    ])
}

/** The reconstructed parts, reduced to what Pi's record can confirm: no streaming state, and the tool output's model-visible content. */
function comparable(parts: unknown[]): unknown[] {
  return parts.map((part) => {
    const { state: _state, providerMetadata: _meta, output, ...rest } = part as Record<string, unknown> & { output?: { content?: unknown } }
    return output === undefined ? rest : { ...rest, output: { content: output.content } }
  })
}

const cases: { file: string; prompt: number; finishReason: FinishReason; errorText?: string }[] = [
  { file: 'stream.jsonl', prompt: 0, finishReason: 'stop' },
  { file: 'stream.jsonl', prompt: 1, finishReason: 'error', errorText: '500: {"message":"fake provider forced HTTP 500","type":"fake_error"}' },
  { file: 'write.jsonl', prompt: 0, finishReason: 'stop' },
  { file: 'abort.jsonl', prompt: 0, finishReason: 'interrupted' },
  { file: 'abort.jsonl', prompt: 1, finishReason: 'interrupted' },
  { file: 'approval.jsonl', prompt: 0, finishReason: 'stop' },
  { file: 'delegate.jsonl', prompt: 0, finishReason: 'stop' },
  { file: 'crash-resume.jsonl', prompt: 0, finishReason: 'stop' },
  { file: 'crash-resume.jsonl', prompt: 1, finishReason: 'stop' },
  { file: 'clean-home.jsonl', prompt: 0, finishReason: 'stop' },
  { file: 'stream.bun.jsonl', prompt: 0, finishReason: 'stop' },
  { file: 'stream.bun.jsonl', prompt: 1, finishReason: 'error', errorText: '500: {"message":"fake provider forced HTTP 500","type":"fake_error"}' },
]

test('every settled prompt of the real captures is accounted for', () => {
  const counted = Object.fromEntries([...new Set(cases.map((c) => c.file))].map((file) => [file, settledPrompts(file).length]))
  expect(counted).toEqual(Object.fromEntries([...new Set(cases.map((c) => c.file))].map((file) => [file, cases.filter((c) => c.file === file).length])))
})

for (const { file, prompt, finishReason, errorText } of cases) {
  test(`${file} prompt ${prompt}: the UIMessage matches Pi's own messages and ends ${finishReason}`, async () => {
    const events = settledPrompts(file)[prompt]!
    const mapped = await mapPrompt(events)
    expect(comparable(mapped.message?.parts ?? [])).toEqual(expectedParts(events))
    expect(mapped.finishReason).toBe(finishReason)
    expect(mapped.errors).toEqual(errorText === undefined ? [] : [errorText])
  })
}
