import { describe, expect, test } from 'bun:test'
import { applyRecord, createSessionView, type SessionRecord } from '@bangent/sdk'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { blocksOf, formatToolSummary, stepDiff, toolGroupStats } from '../src/chat/transcript'

const capture = (file: string): SessionRecord[] =>
  readFileSync(join(import.meta.dir, '../../../docs/spikes/pi-rpc', file), 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as { dir: string; raw: { type?: string } })
    .filter((entry) => entry.dir === 'out' && entry.raw.type !== 'response')
    .map((entry) => entry.raw as SessionRecord)

describe('a captured Pi run reads as prompt, reply, tool calls, reply', () => {
  test('tool calls between two replies form one group with their results', () => {
    const view = capture('stream.jsonl').reduce(applyRecord, createSessionView())
    const blocks = blocksOf(view)
    expect(blocks.map((block) => block.kind).slice(0, 4)).toEqual(['user', 'text', 'tools', 'text'])
    const tools = blocks.find((block) => block.kind === 'tools')
    expect(tools?.kind === 'tools' && tools.steps.map((step) => [step.name, step.status])).toEqual([['bash', 'done']])
  })

  test('mid-run, the streaming reply and the running tool show as they are', () => {
    const records = capture('stream.jsonl')
    const started = records.findIndex((record) => record.type === 'tool_execution_start')
    const blocks = blocksOf(records.slice(0, started + 1).reduce(applyRecord, createSessionView()))
    const tools = blocks.find((block) => block.kind === 'tools')
    expect(tools?.kind === 'tools' && tools.steps[0]?.status).toBe('running')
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

test("an edit shows Pi's unified patch; a group sums its durations and names the running step", () => {
  const steps = [
    { id: 'a', name: 'edit', args: { path: 'x.ts' }, status: 'done' as const, durationMs: 300, output: { content: [], details: { diff: ' 1 a', patch: '--- x.ts\n+++ x.ts\n@@ -1 +1 @@\n-a\n+b' } } },
    { id: 'b', name: 'bash', args: { command: 'bun test' }, status: 'running' as const },
  ]
  expect(stepDiff(steps[0]!)).toStartWith('--- x.ts')
  expect(formatToolSummary(toolGroupStats(steps), steps)).toBe('2 tool calls · 300ms · bash')
  expect(formatToolSummary(toolGroupStats([steps[0]!]), [steps[0]!])).toBe('edit x.ts · 300ms')
})
