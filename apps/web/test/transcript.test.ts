import { describe, expect, test } from 'bun:test'
import { applyRecord, createSessionView, type SessionRecord } from '@bangent/sdk'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  blocksOf,
  formatToolSummary,
  formatTraceSummary,
  stepDiff,
  stepDiffStats,
  thinkingPreview,
  toolGroupStats,
  traceStats,
} from '../src/chat/transcript'

const capture = (file: string): SessionRecord[] =>
  readFileSync(join(import.meta.dir, '../../../docs/spikes/pi-rpc', file), 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as { dir: string; raw: { type?: string } })
    .filter((entry) => entry.dir === 'out' && entry.raw.type !== 'response')
    .map((entry) => entry.raw as SessionRecord)

describe('a captured Pi run reads as prompt, reply, trace, reply', () => {
  test('tool calls between two replies form one trace with their results', () => {
    const view = capture('stream.jsonl').reduce(applyRecord, createSessionView())
    const blocks = blocksOf(view)
    expect(blocks.map((block) => block.kind).slice(0, 4)).toEqual(['user', 'text', 'trace', 'text'])
    const trace = blocks.find((block) => block.kind === 'trace')
    expect(
      trace?.kind === 'trace' &&
        trace.items.map((item) => (item.kind === 'tool' ? [item.step.name, item.step.status] : ['thinking', item.step.streaming])),
    ).toEqual([['bash', 'done']])
  })

  test('mid-run, the streaming reply and the running tool show as they are', () => {
    const records = capture('stream.jsonl')
    const started = records.findIndex((record) => record.type === 'tool_execution_start')
    const blocks = blocksOf(records.slice(0, started + 1).reduce(applyRecord, createSessionView()))
    const trace = blocks.find((block) => block.kind === 'trace')
    expect(trace?.kind === 'trace' && trace.items[0]?.kind === 'tool' && trace.items[0].step.status).toBe('running')
  })
})

describe('thinking and tool calls fold into one collapsible trace', () => {
  test('alternating thoughts and tool rounds collapse into a single trace block', () => {
    const view = {
      ...createSessionView({
        messages: [
          { role: 'user', content: 'check repo', timestamp: 1 },
          {
            role: 'assistant',
            content: [
              { type: 'thinking', thinking: 'First inspect files.\nThen run tests.' },
              { type: 'toolCall', id: 't1', name: 'read', arguments: { path: 'a.ts' } },
              { type: 'toolCall', id: 't2', name: 'read', arguments: { path: 'b.ts' } },
            ],
            stopReason: 'toolUse',
            timestamp: 2,
          },
          { role: 'toolResult', toolCallId: 't1', toolName: 'read', content: [{ type: 'text', text: 'a' }], isError: false, timestamp: 3 },
          { role: 'toolResult', toolCallId: 't2', toolName: 'read', content: [{ type: 'text', text: 'b' }], isError: false, timestamp: 4 },
          {
            role: 'assistant',
            content: [
              { type: 'text', text: '  \n  ' },
              { type: 'thinking', thinking: 'Now run bash.' },
              { type: 'toolCall', id: 't3', name: 'bash', arguments: { command: 'bun test' } },
            ],
            stopReason: 'toolUse',
            timestamp: 5,
          },
          { role: 'toolResult', toolCallId: 't3', toolName: 'bash', content: [{ type: 'text', text: 'ok' }], isError: false, timestamp: 6 },
        ],
      }),
      running: true,
      streaming: {
        role: 'assistant' as const,
        content: [{ type: 'thinking' as const, thinking: 'Summarizing results...' }],
        stopReason: 'stop' as const,
        timestamp: 7,
      },
      tools: {
        t1: { toolCallId: 't1', toolName: 'read', args: { path: 'a.ts' }, running: false, durationMs: 12 },
        t2: { toolCallId: 't2', toolName: 'read', args: { path: 'b.ts' }, running: false, durationMs: 21 },
        t3: { toolCallId: 't3', toolName: 'bash', args: { command: 'bun test' }, running: false, durationMs: 8 },
      },
    }

    const blocks = blocksOf(view)
    expect(blocks.map((block) => block.kind)).toEqual(['user', 'trace'])
    const trace = blocks[1]!
    expect(trace.kind).toBe('trace')
    if (trace.kind !== 'trace') return
    expect(trace.items.map((item) => (item.kind === 'thinking' ? `thinking:${item.step.streaming}` : `tool:${item.step.name}`))).toEqual([
      'thinking:false',
      'tool:read',
      'tool:read',
      'thinking:false',
      'tool:bash',
      'thinking:true',
    ])
    const stats = traceStats(trace.items)
    expect(stats).toMatchObject({ toolCount: 3, thoughtCount: 3, thinking: true, running: true, durationMs: 41 })
    expect(formatTraceSummary(stats, trace.items, true)).toBe('Thinking… · 3 tool calls · 41ms')
    const settledItems = trace.items.slice(0, -1)
    expect(formatTraceSummary(traceStats(settledItems), settledItems, true)).toBe('Thinking… · 3 tool calls · 41ms')
    expect(formatTraceSummary(traceStats(settledItems), settledItems, false)).toBe('Thought · 3 tool calls · 41ms')
  })

  test('a streaming trace keeps its block id once the first assistant message settles', () => {
    const streamingView = {
      ...createSessionView({ messages: [{ role: 'user', content: 'hi', timestamp: 1 }] }),
      running: true,
      streaming: {
        role: 'assistant' as const,
        content: [
          { type: 'thinking' as const, thinking: 'Planning' },
          { type: 'toolCall' as const, id: 't1', name: 'bash', arguments: { command: 'ls' } },
        ],
        stopReason: 'toolUse' as const,
        timestamp: 2,
      },
    }
    const settledView = {
      ...createSessionView({
        messages: [
          { role: 'user', content: 'hi', timestamp: 1 },
          {
            role: 'assistant',
            content: [
              { type: 'thinking', thinking: 'Planning' },
              { type: 'toolCall', id: 't1', name: 'bash', arguments: { command: 'ls' } },
            ],
            stopReason: 'toolUse',
            timestamp: 2,
          },
        ],
      }),
      running: true,
    }

    const before = blocksOf(streamingView)[1]!
    const after = blocksOf(settledView)[1]!
    expect(before.id).toBe(after.id)
    expect(before.kind === 'trace' && before.items[0]?.kind === 'thinking' && before.items[0].step.streaming).toBe(false)
  })

  test('visible text separates traces while thinking-only traces format concisely', () => {
    const view = createSessionView({
      messages: [
        { role: 'user', content: 'go', timestamp: 1 },
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'Think once' },
            { type: 'text', text: 'Halfway there.' },
          ],
          stopReason: 'stop',
          timestamp: 2,
        },
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'Check output' },
            { type: 'toolCall', id: 't1', name: 'bash', arguments: { command: 'ls' } },
          ],
          stopReason: 'toolUse',
          timestamp: 3,
        },
        { role: 'toolResult', toolCallId: 't1', toolName: 'bash', content: [{ type: 'text', text: 'a' }], isError: false, timestamp: 4 },
        { role: 'assistant', content: [{ type: 'text', text: 'All done.' }], stopReason: 'stop', timestamp: 5 },
      ],
    })

    const blocks = blocksOf(view)
    expect(blocks.map((block) => block.kind)).toEqual(['user', 'trace', 'text', 'trace', 'text'])
    const first = blocks[1]!
    const second = blocks[3]!
    if (first.kind === 'trace') expect(formatTraceSummary(traceStats(first.items), first.items)).toBe('Thought')
    if (second.kind === 'trace') expect(formatTraceSummary(traceStats(second.items), second.items)).toBe('Thought · bash ls')
  })
})

test('an error and a stop end a reply with a note; system messages and hidden custom messages are not shown', () => {
  const view = createSessionView({
    messages: [
      { role: 'system', content: 'You are Pi.', timestamp: 0 },
      { role: 'user', content: 'hi', timestamp: 1 },
      { role: 'assistant', content: [], stopReason: 'error', errorMessage: '401 invalid x-api-key', timestamp: 2 },
      { role: 'custom', customType: 'x', content: 'hidden', display: false, timestamp: 3 },
      { role: 'user', content: [{ type: 'text', text: 'again' }, { type: 'image', data: 'AAAA', mimeType: 'image/png' }], timestamp: 4 },
      { role: 'assistant', content: [{ type: 'text', text: 'partial' }], stopReason: 'aborted', timestamp: 5 },
      { role: 'bashExecution', command: 'ls', output: 'a\n', exitCode: 0, cancelled: false, truncated: false, timestamp: 6 },
    ],
  })
  expect(blocksOf(view).map((block) => [block.kind, 'text' in block ? block.text : block.kind === 'bash' ? block.command : ''])).toEqual([
    ['user', 'hi'],
    ['note', '401 invalid x-api-key'],
    ['user', 'again'],
    ['text', 'partial'],
    ['note', 'Stopped.'],
    ['bash', 'ls'],
  ])
})

test("an edit shows Pi's unified patch and diff counts; a group sums its durations and names the running step", () => {
  const steps = [
    { id: 'a', name: 'edit', args: { path: 'x.ts' }, status: 'done' as const, durationMs: 300, output: { content: [], details: { diff: ' 1 a', patch: '--- x.ts\n+++ x.ts\n@@ -1 +1 @@\n-a\n+b\n+c' } } },
    { id: 'b', name: 'bash', args: { command: 'bun test' }, status: 'running' as const },
  ]
  expect(stepDiff(steps[0]!)).toStartWith('--- x.ts')
  expect(stepDiffStats(steps[0]!)).toEqual({ added: 2, removed: 1 })
  expect(thinkingPreview('\n  First   line\nSecond line')).toBe('First line')
  expect(formatToolSummary(toolGroupStats(steps), steps)).toBe('2 tool calls · 300ms · bash')
  expect(formatToolSummary(toolGroupStats([steps[0]!]), [steps[0]!])).toBe('edit x.ts · 300ms')
})
