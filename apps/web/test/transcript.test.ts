import { describe, expect, test } from 'bun:test'
import { applyRecord, createSessionView } from '@bangent/sdk';
import type { AssistantMessage, SessionRecord, SessionView } from '@bangent/sdk';
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createTranscriptSearch } from '../../../packages/agent/src/sessions/transcript-search'
import { blocksOf, editReviewPath, editReviews, formatToolSummary, formatTraceSummary, stepDiff, stepDiffStats, thinkingPreview, toolGroupStats, traceStats } from '../src/chat/transcript';
import { translator } from '../src/i18n/translate'
import { formatSessionMarkdown } from '../src/chat/export-markdown'
import type { ToolStep } from '../src/chat/transcript';

const capture = (file: string): Array<SessionRecord> =>
  readFileSync(join(import.meta.dir, '../../../docs/spikes/pi-rpc', file), 'utf8')
    .split('\n')
    .flatMap((line) => {
      if (!line.trim()) {return []}
      const entry: { dir: 'in' | 'harness'; raw: unknown } | { dir: 'out'; raw: SessionRecord | { type: 'response' } } = JSON.parse(line)
      return entry.dir === 'out' && entry.raw.type !== 'response' ? [entry.raw] : []
    })

describe('a captured Pi run folds intermediate replies and tool calls before the final reply', () => {
  test('pre-tool narration and tool calls fold into one trace, leaving only the final reply visible', () => {
    const view = capture('stream.jsonl').reduce(applyRecord, createSessionView())
    const blocks = blocksOf(view)
    expect(blocks.map((block) => block.kind).slice(0, 3)).toEqual(['user', 'trace', 'text'])
    const trace = blocks[1]
    expect(
      trace.kind === 'trace' &&
        trace.items.map((item) => (item.kind === 'tool' ? [item.step.name, item.step.status] : [item.kind, item.step.text])),
    ).toEqual([
      ['message', 'Running the command.'],
      ['bash', 'done'],
    ])
  })

  test('mid-run, the pre-tool narration and running tool stay folded together in the active trace', () => {
    const records = capture('stream.jsonl')
    const started = records.findIndex((record) => record.type === 'tool_execution_start')
    const blocks = blocksOf(records.slice(0, started + 1).reduce(applyRecord, createSessionView()))
    expect(blocks.map((block) => block.kind)).toEqual(['user', 'trace'])
    const trace = blocks[1]
    expect(trace.kind === 'trace' && trace.items[1]?.kind === 'tool' && trace.items[1].step.status).toBe('running')
  })
})

test('only a completed private fallback offers its original; exports contain just the readable answer', () => {
  const text = 'The list wasn’t displayed. You can enter one item per line.'
  const originalReplyId = crypto.randomUUID()
  const reply: AssistantMessage = { role: 'assistant', timestamp: 1, interactiveReply: false, stopReason: 'stop', originalReplyId,
    content: [{ type: 'text', text }] }
  const view = createSessionView({ messages: [reply] })
  expect(blocksOf(view)).toEqual([{ kind: 'text', id: 'm0:0', text, streaming: false, originalReplyId }])
  const exported = formatSessionMarkdown({ view })
  expect(exported).toContain(text)
  expect(exported).not.toContain(originalReplyId)
  expect(blocksOf({ ...createSessionView(), streaming: reply })[0]).not.toHaveProperty('originalReplyId')
  for (const stopReason of ['aborted', 'error', 'length'] as const) {
    expect(blocksOf(createSessionView({ messages: [{ ...reply, stopReason }] }))[0]).not.toHaveProperty('originalReplyId')
  }
})

test('only the default tool name is localized, not prose, results or other tools', () => {
  const prompt = 'Explain `project_default` and `follow_up` in the example.'
  const args = { action: 'add', text: 'Use the west entrance.' }
  const view = createSessionView({ messages: [
    { role: 'user', timestamp: 1, content: prompt },
    { role: 'assistant', timestamp: 2, stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'pref', name: 'project_default', arguments: args }] },
    { role: 'toolResult', timestamp: 3, toolCallId: 'pref', toolName: 'project_default', isError: false, content: [{ type: 'text', text: 'Saved project default.' }] },
    { role: 'assistant', timestamp: 4, stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'other', name: 'project_default_example', arguments: { path: 'notes' } }] },
  ] })
  for (const [locale, name] of [['en', 'Private default'], ['zh', '私聊偏好']] as const) {
    const t = translator(locale)
    const [user, trace] = blocksOf(view, t)
    expect(user).toMatchObject({ kind: 'user', text: prompt })
    expect(trace).toMatchObject({ kind: 'trace', items: [
      { kind: 'tool', step: { name, status: 'done', args, output: { content: [{ type: 'text', text: 'Saved project default.' }] } } },
      { kind: 'tool', step: { name: 'project_default_example', args: { path: 'notes' } } },
    ] })
    const exported = formatSessionMarkdown({ view, t })
    expect(exported).toContain(prompt)
    expect(exported).toContain(`- \`${name}\``)
    expect(exported).not.toContain('- `project_default`')
  }
  const search = createTranscriptSearch()
  const fields = (query: string, mode: 'compact' | 'summary') => search({
    sessionId: 'test', epoch: 'test', traceEpoch: 'test', messages: view.messages,
  }, { view: mode, query }).hits.map(hit => [hit.field, hit.messageIndex])
  expect(fields('project_default', 'compact')).toEqual([['text', 0], ['tool-name', 3]])
  expect(fields('project_default', 'summary')).toEqual([['text', 0], ['tool-name', 1], ['tool-name', 3]])
  expect(fields('Saved project default.', 'compact')).toEqual([['tool-output', 2]])
})

test('an expired default has a localized notice outside the collapsed trace without an assistant reply', () => {
  const call = { toolName: 'project_default', toolCallId: 'a' }
  const view = createSessionView({ messages: [
    { role: 'assistant', timestamp: 1, stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'a', name: 'project_default', arguments: {} }] },
  ] })
  const details = 'project-default-expired'
  const live = applyRecord(view, { type: 'tool_execution_end', ...call, isError: true, result: { content: [], details } })
  expect(blocksOf(live)[0]).toMatchObject({ kind: 'trace', notice: expect.stringContaining('made no changes') })
  const replay = applyRecord(view, { type: 'message_end', message: { role: 'toolResult', ...call, timestamp: 2, isError: true, content: [], outputDeferred: true, details } })
  expect(blocksOf(replay, translator('zh'))[0]).toMatchObject({ kind: 'trace', notice: expect.stringContaining('本次未修改'),
    items: [{ kind: 'tool', step: { name: '私聊偏好', status: 'failed', outputDeferred: true } }] })
  const otherError = applyRecord(view, { type: 'tool_execution_end', ...call, isError: true, result: { content: [{ type: 'text', text: details }] } })
  expect(blocksOf(otherError)[0]).not.toHaveProperty('notice')
})

describe('thinking, intermediate replies and tool calls fold into one collapsible trace', () => {
  test('alternating thoughts, intermediate replies and tool rounds collapse into a single trace block', () => {
    const view = {
      ...createSessionView({
        messages: [
          { role: 'user', content: 'check repo', timestamp: 1 },
          {
            role: 'assistant',
            content: [
              { type: 'thinking', thinking: 'First inspect files.\nThen run tests.' },
              { type: 'text', text: 'Inspecting files first.' },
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
              { type: 'text', text: 'Running tests now.' },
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
    const trace = blocks[1]
    expect(trace.kind).toBe('trace')
    if (trace.kind !== 'trace') {return}
    expect(
      trace.items.map((item) =>
        item.kind === 'thinking' ? `thinking:${item.step.streaming}` : item.kind === 'message' ? `message:${item.step.text}` : `tool:${item.step.name}`,
      ),
    ).toEqual([
      'thinking:false',
      'message:Inspecting files first.',
      'tool:read',
      'tool:read',
      'thinking:false',
      'message:Running tests now.',
      'tool:bash',
      'thinking:true',
    ])
    const stats = traceStats(trace.items)
    expect(stats).toMatchObject({ toolCount: 3, thoughtCount: 3, messageCount: 2, thinking: true, running: true, durationMs: 41 })
    expect(formatTraceSummary(stats, trace.items, true)).toBe('Thinking… · 3 tool calls, 2 messages · 41ms')
    const settledItems = trace.items.slice(0, -1)
    expect(formatTraceSummary(traceStats(settledItems), settledItems, true)).toBe('Thinking… · 3 tool calls, 2 messages · 41ms')
    expect(formatTraceSummary(traceStats(settledItems), settledItems, false)).toBe('Thought · 3 tool calls, 2 messages · 41ms')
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

    const before = blocksOf(streamingView)[1]
    const after = blocksOf(settledView)[1]
    expect(before.id).toBe(after.id)
    expect(before.kind === 'trace' && before.items[0]?.kind === 'thinking' && before.items[0].step.streaming).toBe(false)
  })

  test('multiple replies in one turn fold into the trace, leaving only the final reply outside', () => {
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
    expect(blocks.map((block) => block.kind)).toEqual(['user', 'trace', 'text'])
    const trace = blocks[1]
    const reply = blocks[2]
    expect(reply.kind === 'text' && reply.text).toBe('All done.')
    if (trace.kind === 'trace') {
      expect(trace.items.map((item) => item.kind)).toEqual(['thinking', 'message', 'thinking', 'tool'])
      expect(formatTraceSummary(traceStats(trace.items), trace.items)).toBe('Thought · bash ls, 1 message')
    }
  })

  test('a thinking-only turn formats concisely and keeps its final reply outside', () => {
    const view = createSessionView({
      messages: [
        { role: 'user', content: 'explain', timestamp: 1 },
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'Consider edge cases' },
            { type: 'text', text: 'Here is the explanation.' },
          ],
          stopReason: 'stop',
          timestamp: 2,
        },
      ],
    })
    const blocks = blocksOf(view)
    expect(blocks.map((block) => block.kind)).toEqual(['user', 'trace', 'text'])
    const trace = blocks[1]
    if (trace.kind === 'trace') {expect(formatTraceSummary(traceStats(trace.items), trace.items)).toBe('Thought')}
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
  const steps: Array<ToolStep> = [
    { id: 'a', name: 'edit', args: { path: 'x.ts' }, status: 'done' as const, durationMs: 300, output: { content: [], details: { diff: ' 1 a', patch: '--- x.ts\n+++ x.ts\n@@ -1 +1 @@\n-a\n+b\n+c' } } },
    { id: 'b', name: 'bash', args: { command: 'bun test' }, status: 'running' as const },
  ]
  expect(stepDiff(steps[0])).toStartWith('--- x.ts')
  expect(stepDiffStats(steps[0])).toEqual({ added: 2, removed: 1 })
  expect(thinkingPreview('\n  First   line\nSecond line')).toBe('First line')
  expect(formatToolSummary(toolGroupStats(steps), steps)).toBe('2 tool calls · 300ms · bash')
  expect(formatToolSummary(toolGroupStats([steps[0]]), [steps[0]])).toBe('edit x.ts · 300ms')
})

test('edit review requires a completed file edit with changes or a retrievable result', () => {
  const path = '南区/交付/周报.md'
  const edit: ToolStep = { id: 'edit1', name: 'edit', args: { path }, status: 'done', output: { content: [], details: { patch: '-15:00\n+16:00' } } }
  const deferred: ToolStep = { ...edit, output: undefined, outputDeferred: true }
  expect(editReviewPath(edit)).toBe(path)
  expect(editReviewPath(deferred, 's')).toBe(path)
  expect(editReviewPath(deferred)).toBeUndefined()
  for (const status of ['failed', 'running', 'streaming'] as const) {
    expect(editReviewPath({ ...edit, status })).toBeUndefined()
    expect(editReviewPath({ ...deferred, status }, 's')).toBeUndefined()
  }
  expect(editReviewPath({ ...edit, name: 'read' })).toBeUndefined()
  expect(editReviewPath({ ...edit, args: { command: path } })).toBeUndefined()
  for (const patch of [undefined, '', '--- file\n+++ file\n context']) {
    expect(editReviewPath({ ...edit, output: { content: [], details: { patch } } })).toBeUndefined()
  }
})

test('edit review and the tool counts distinguish signed body lines from file headers', () => {
  const headers = '--- x\n+++ x\n'
  const step = (body: string): ToolStep => ({ id: 'a', name: 'edit', args: { path: 'x' }, status: 'done', output: { content: [], details: { patch: headers + body } } })
  for (const line of ['----', '--- todo', '+++i;']) {
    const edit = step(`${line.startsWith('+') ? '@@ -1,0 +1 @@' : '@@ -1 +1,0 @@'}\n${line}\n`)
    expect(editReviewPath(edit)).toBe('x')
    expect(stepDiffStats(edit)).toEqual(line.startsWith('+') ? { added: 1, removed: 0 } : { added: 0, removed: 1 })
  }
  for (const body of ['', '@@ -1 +1 @@\n unchanged']) {
    expect(editReviewPath(step(body))).toBeUndefined()
    expect(stepDiffStats(step(body))).toBeUndefined()
  }
})

test('only the latest three edits remain inline; earlier calls retain order and identity', () => {
  const items = Array.from({ length: 18 }, (_, index) => ({
    kind: 'tool' as const,
    step: { id: String(index + 1), name: 'edit', args: { path: index < 9 ? 'a/x' : 'b/x' }, status: 'done' as const, outputDeferred: true as const },
  }))
  const { earlier, recent } = editReviews([...items, { kind: 'tool', step: { ...items[0].step, status: 'failed' } }], 's')
  expect(recent.map(({ step }) => step.id)).toEqual(['16', '17', '18'])
  expect([...earlier, ...recent].map(({ step, position }) => [step.id, position])).toEqual(items.map(({ step }, i) => [step.id, i + 1]))
  expect(editReviews(items.slice(0, 3), 's').earlier).toEqual([])
})

const lostStatus = (view: SessionView) =>
  blocksOf(view).flatMap((block) => (block.kind === 'trace' ? block.items : [])).find((item) => item.kind === 'tool' && item.step.id === 'lost')?.step

test('a tool call cut off by a restart reads as failed, not running, once the conversation has moved on', () => {
  const cut = {
    role: 'assistant' as const,
    content: [{ type: 'toolCall' as const, id: 'lost', name: 'bash', arguments: { command: 'pkill -f server.ts' } }],
    stopReason: 'toolUse' as const,
    timestamp: 1,
  }
  const resumed = {
    ...createSessionView({
      messages: [
        { role: 'user', content: 'test it', timestamp: 0 },
        cut,
        { role: 'user', content: '继续', timestamp: 2 },
        { role: 'assistant', content: [{ type: 'toolCall', id: 'next', name: 'bash', arguments: { command: 'bun test' } }], stopReason: 'toolUse', timestamp: 3 },
      ],
    }),
    running: true,
  }
  expect(lostStatus(resumed)).toMatchObject({ status: 'failed' })
  expect(blocksOf(resumed).flatMap((block) => (block.kind === 'trace' ? block.items : [])).find((item) => item.step.id === 'next')).toMatchObject({ step: { status: 'running' } })

  const stillRunning = { ...createSessionView({ messages: [{ role: 'user', content: 'test it', timestamp: 0 }, cut] }), running: true }
  expect(lostStatus(stillRunning)).toMatchObject({ status: 'running' })
})

test('a finished run ends with the server-measured duration, tokens and cost', () => {
  const view = createSessionView({
    messages: [
      { role: 'user', content: 'test it', timestamp: 1 },
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'Done.' }],
        stopReason: 'stop',
        timestamp: 2,
        usage: {
          input: 1000, output: 200, cacheRead: 0, cacheWrite: 0, totalTokens: 1200,
          cost: { input: 0.001, output: 0.002, cacheRead: 0, cacheWrite: 0, total: 0.003 },
        },
      },
    ],
  })
  const done = applyRecord(view, { type: 'bangent_turn', timestamp: 2, durationMs: 1234 })
  expect(blocksOf(done).map((block) => block.kind)).toEqual(['user', 'text', 'metrics'])
  expect(blocksOf(done)[2]).toEqual({ kind: 'metrics', id: 'metrics-m1:0', metrics: { durationMs: 1234, tokens: 1200, cost: 0.003 } })
  expect(blocksOf({ ...done, running: true }).map((block) => block.kind)).toEqual(['user', 'text'])
})

const twoMessages = () => createSessionView({
  messages: [
    { role: 'user', content: 'first', timestamp: 1 },
    { role: 'assistant', content: [{ type: 'text', text: 'answer' }], stopReason: 'stop', timestamp: 2 },
  ],
})

describe('a page loaded before the newest one keeps every id it had', () => {
  test('one folded process keeps the original answer slot, interactive view and later live ids', () => {
    const view = createSessionView({ messages: [
      { role: 'user', content: 'first', timestamp: 1 },
      {
        role: 'assistant', timestamp: 2, stopReason: 'stop', content: [{ type: 'text', text: 'answer' }],
        folded: { epoch: 'live', traceEpoch: 'version', from: 5, end: 38, answer: 37, slot: 1, toolCount: 16, messageCount: 3, thoughtCount: 2, failures: 0 },
        bangentView: { version: 2, program: 'root = Col([intro])', id: 'answer-id' },
      },
      { role: 'user', content: 'next', timestamp: 3 },
    ] })
    const blocks = blocksOf({ ...view, streaming: { role: 'assistant', timestamp: 4, content: [{ type: 'text', text: 'next answer' }], stopReason: 'pending' } }, undefined, 4)
    expect(blocks.map(block => block.id)).toEqual(['m4', 'trace-m5', 'm37:1', 'm38', 'm39:0'])
    expect(blocks[1]).toMatchObject({ kind: 'trace', items: [], folded: { toolCount: 16, messageCount: 3 } })
    expect(blocks[2]).toMatchObject({ kind: 'text', text: 'answer', answerId: 'answer-id' })
  })

  test('ids count from the page base, so a prepended page shifts nothing', () => {
    expect(blocksOf(twoMessages()).map((block) => block.id)).toEqual(['m0', 'm1:0'])
    expect(blocksOf(twoMessages(), undefined, 4).map((block) => block.id)).toEqual(['m4', 'm5:0'])
    expect(blocksOf({ ...twoMessages(), streaming: { role: 'assistant', content: [{ type: 'text', text: 'more' }], stopReason: 'stop', timestamp: 3 } }, undefined, 4).map((block) => block.id)).toContain('m6:0')
  })
})
