import { describe, expect, test } from 'bun:test'
import type { UIMessage } from 'ai'
import { diffPreview, diffPreviewLimits } from '../src/chat/diff-preview'
import {
  formatDuration,
  formatToolAnnouncement,
  formatToolSummary,
  groupConversation,
  isToolRunning,
  stepText,
  toolGroupStats,
  toolTarget,
  type ToolPart,
  type ToolTiming,
} from '../src/chat/tool-groups'

const done = (id: string, toolName = 'bash', input: unknown = { command: 'bun test' }): ToolPart => ({
  type: 'dynamic-tool',
  toolName,
  toolCallId: id,
  state: 'output-available',
  input,
  output: 'ok',
})

const failed = (id: string): ToolPart => ({
  type: 'dynamic-tool',
  toolName: 'bash',
  toolCallId: id,
  state: 'output-error',
  input: { command: 'bun run lint' },
  errorText: 'lint failed',
})

const running = (id: string, toolName = 'edit'): ToolPart => ({
  type: 'dynamic-tool',
  toolName,
  toolCallId: id,
  state: 'input-available',
  input: { path: 'apps/web/src/routes/index.tsx' },
})

const user = (id: string, text: string): UIMessage => ({ id, role: 'user', parts: [{ type: 'text', text }] })
const assistant = (id: string, parts: UIMessage['parts']): UIMessage => ({ id, role: 'assistant', parts })
const text = (value: string) => ({ type: 'text' as const, text: value })

const shape = (messages: UIMessage[]) =>
  groupConversation(messages).map((block) => (block.kind === 'tool-group' ? block.steps.map((s) => s.toolCallId) : block.kind))

describe('groupConversation', () => {
  test('empty input yields no blocks', () => {
    expect(groupConversation([])).toEqual([])
  })

  test('text-only messages produce no tool group', () => {
    const blocks = groupConversation([user('u1', 'hi'), assistant('a1', [{ type: 'step-start' }, text('hello'), text('')])])
    expect(blocks.map((block) => block.kind)).toEqual(['user', 'assistant-text'])
  })

  test('a single tool is a group of one', () => {
    expect(shape([assistant('a1', [done('t1')])])).toEqual([['t1']])
  })

  test('consecutive tool parts in one message form one group', () => {
    const blocks = groupConversation([assistant('a1', [{ type: 'step-start' }, done('t1'), { type: 'step-start' }, done('t2')])])
    expect(blocks).toEqual([{ kind: 'tool-group', id: 'tools-t1', steps: [done('t1'), done('t2')] }])
  })

  test('tool parts in consecutive assistant messages form one group', () => {
    expect(shape([assistant('a1', [done('t1')]), assistant('a2', [{ type: 'reasoning', text: 'hm' }, done('t2')])])).toEqual([
      ['t1', 't2'],
    ])
  })

  test('assistant text between tools splits groups and keeps order', () => {
    expect(shape([assistant('a1', [done('t1'), text('half way'), done('t2'), text('done')])])).toEqual([
      ['t1'],
      'assistant-text',
      ['t2'],
      'assistant-text',
    ])
  })

  test('empty assistant text flushes the group without a block', () => {
    expect(shape([assistant('a1', [done('t1'), text(''), done('t2')])])).toEqual([['t1'], ['t2']])
  })

  test('a user message between tools splits groups', () => {
    const blocks = groupConversation([assistant('a1', [done('t1')]), user('u1', 'go on'), assistant('a2', [done('t2')])])
    expect(blocks.map((block) => block.kind)).toEqual(['tool-group', 'user', 'tool-group'])
    expect(blocks[1]).toEqual({ kind: 'user', id: 'u1', text: 'go on', files: [] })
  })

  test('a user message lists its attached file names', () => {
    const message = {
      id: 'u2',
      role: 'user' as const,
      parts: [
        { type: 'text' as const, text: 'see attached' },
        { type: 'file' as const, mediaType: 'text/plain', filename: 'notes.txt', url: 'data:text/plain;base64,aGk=' },
      ],
    }
    expect(groupConversation([message])).toEqual([{ kind: 'user', id: 'u2', text: 'see attached', files: ['notes.txt'] }])
  })
})

describe('tool stats', () => {
  test('preliminary output keeps a step running', () => {
    expect(isToolRunning({ ...done('t1'), preliminary: true } as ToolPart)).toBe(true)
    expect(isToolRunning({ ...running('t1'), state: 'input-streaming', input: undefined } as ToolPart)).toBe(true)
    expect(isToolRunning(done('t1'))).toBe(false)
    expect(isToolRunning(failed('t1'))).toBe(false)
  })

  test('a running group measures to now and names the current step', () => {
    const timings = new Map<string, ToolTiming>([
      ['t1', { startedAt: 1000, endedAt: 1300 }],
      ['t2', { startedAt: 1300 }],
    ])
    const stats = toolGroupStats([done('t1'), running('t2')], timings, 2800)
    expect(stats).toEqual({ count: 2, running: true, failed: false, failures: 0, durationMs: 1800, currentStep: running('t2') })
  })

  test('a finished group measures earliest start to latest end and counts failures', () => {
    const timings = new Map<string, ToolTiming>([
      ['t1', { startedAt: 1000, endedAt: 1200 }],
      ['t2', { startedAt: 1200, endedAt: 1320 }],
    ])
    expect(toolGroupStats([done('t1'), failed('t2')], timings, 9999)).toEqual({
      count: 2,
      running: false,
      failed: true,
      failures: 1,
      durationMs: 320,
    })
  })

  test('no timings means no duration', () => {
    expect(toolGroupStats([done('t1')], new Map(), 5000).durationMs).toBeUndefined()
  })
})

describe('formatting', () => {
  test('formatDuration', () => {
    expect(formatDuration(undefined)).toBe('')
    expect(formatDuration(320.4)).toBe('320ms')
    expect(formatDuration(999)).toBe('999ms')
    expect(formatDuration(1000)).toBe('1.0s')
    expect(formatDuration(1800)).toBe('1.8s')
  })

  test('formatToolSummary', () => {
    expect(formatToolSummary({ count: 4, durationMs: 1800 })).toBe('4 tool calls · 1.8s')
    expect(formatToolSummary({ count: 1, durationMs: 320 })).toBe('1 tool call · 320ms')
    expect(formatToolSummary({ count: 4, durationMs: 1800, currentStep: running('t4') })).toBe('4 tool calls · 1.8s · edit')
    expect(formatToolSummary({ count: 4 })).toBe('4 tool calls')
  })

  test('formatToolAnnouncement', () => {
    const bash = { ...done('t3'), state: 'input-available', output: undefined } as ToolPart
    expect(formatToolAnnouncement({ count: 4, running: true, failed: false, failures: 0, currentStep: bash })).toBe(
      'Running bash bun test',
    )
    expect(formatToolAnnouncement({ count: 4, running: true, failed: false, failures: 0, currentStep: running('t4') })).toBe(
      'Running edit apps/web/src/routes/index.tsx',
    )
    expect(formatToolAnnouncement({ count: 4, running: false, failed: false, failures: 0, durationMs: 1800 })).toBe(
      '4 tool calls finished in 1.8s',
    )
    expect(formatToolAnnouncement({ count: 4, running: false, failed: true, failures: 1, durationMs: 1800 })).toBe(
      '4 tool calls finished in 1.8s with 1 failure',
    )
  })

  test('step text names the action and its path or command', () => {
    expect(stepText(done('t1'))).toBe('bash bun test')
    expect(stepText(done('t2', 'edit', { command: 'apply_patch', path: 'apps/web/src/routes/index.tsx' }))).toBe(
      'edit apps/web/src/routes/index.tsx',
    )
    expect(toolTarget(done('t3', 'ls', {}))).toBeUndefined()
    expect(stepText(done('t3', 'ls', {}))).toBe('ls')
  })
})

describe('diffPreview', () => {
  const meta = ['diff --git a/x b/x', '--- a/x', '+++ b/x', '@@ -1,4 +1,10 @@']
  const body = Array.from({ length: 10 }, (_, index) => `+line ${index}`)

  test('a body limit keeps every leading metadata line and then that many body lines', () => {
    const preview = diffPreview([...meta, ...body], { body: 8 })
    expect(preview.lines).toEqual([...meta, ...body.slice(0, 8)])
    expect(preview.lines).toHaveLength(12)
    expect(preview.truncated).toBe(true)
  })

  test('index lines count as metadata', () => {
    const lines = [meta[0]!, 'index 123..456 100644', ...meta.slice(1), ...body]
    expect(diffPreview(lines, diffPreviewLimits.compact).lines).toHaveLength(13)
  })

  test('the desktop limit counts every line', () => {
    const lines = [...meta, ...Array.from({ length: 36 }, () => ' same')]
    expect(diffPreview(lines, diffPreviewLimits.desktop)).toMatchObject({ truncated: true, lines: lines.slice(0, 30) })
  })

  test('a short diff is not truncated', () => {
    expect(diffPreview([...meta, '+one'], diffPreviewLimits.compact)).toEqual({ lines: [...meta, '+one'], truncated: false })
  })
})
