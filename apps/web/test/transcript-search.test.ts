import { describe, expect, test } from 'bun:test'
import { createSessionView } from '@bangent/sdk'
import type { AgentMessage } from '@bangent/sdk'
import { blocksOf } from '../src/chat/transcript'
import type { Block } from '../src/chat/transcript'
import {
  clampSearchIndex,
  extractMarkdownSegments,
  findMatchOffsets,
  formatSearchCount,
  isDiffLineFolded,
  searchTranscriptBlocks,
  splitTextMatches,
  stepSearchIndex,
} from '../src/chat/transcript-search'

function largeDiff(markerLine: string, bodyLines = 24): string {
  return [
    'diff --git a/src/example.ts b/src/example.ts',
    'index 1234567..89abcde 100644',
    '--- a/src/example.ts',
    '+++ b/src/example.ts',
    '@@ -1,24 +1,24 @@',
    ...Array.from({ length: bodyLines }, (_, i) => (
      i === bodyLines - 2
        ? `+const hiddenTarget = "${markerLine}"`
        : i % 2 === 0
          ? `-const before_${i} = ${i}`
          : `+const after_${i} = ${i}`
    )),
  ].join('\n')
}

describe('transcript-search primitives', () => {
  test('matches case-insensitively without overlap and ignores blank queries', () => {
    expect(findMatchOffsets('Hello hello', '')).toEqual([])
    expect(findMatchOffsets('Hello hello', '   ')).toEqual([])
    expect(findMatchOffsets('AAAA', 'aa')).toEqual([
      { start: 0, end: 2 },
      { start: 2, end: 4 },
    ])
    expect(splitTextMatches('Alpha BETA alpha', 'beta')).toEqual([
      { text: 'Alpha ' },
      { text: 'BETA', matchIndex: 0 },
      { text: ' alpha' },
    ])
  })

  test('extracts prose, code, diff, and unclosed streaming fences in render order', () => {
    const md = [
      'Intro text',
      '```ts',
      'const needle = 1',
      '```',
      'Middle',
      '```diff',
      '--- a/a.ts',
      '+++ b/a.ts',
      '@@ -1 +1 @@',
      '+needle',
      '```',
      '```python',
      'def needle():',
    ].join('\n')

    const segments = extractMarkdownSegments(md, true)
    expect(segments.map((s) => (s.kind === 'code' ? `${s.kind}:${s.codeBlockIndex}:${s.isDiff}` : s.kind))).toEqual([
      'prose',
      'code:0:false',
      'prose',
      'code:1:true',
      'code:2:false',
    ])
  })

  test('navigates cyclically forward/backward and formats restrained counts', () => {
    expect(stepSearchIndex(0, 0, 1)).toBe(-1)
    expect(stepSearchIndex(0, 0, -1)).toBe(-1)
    expect(stepSearchIndex(0, 3, 1)).toBe(1)
    expect(stepSearchIndex(2, 3, 1)).toBe(0)
    expect(stepSearchIndex(0, 3, -1)).toBe(2)
    expect(stepSearchIndex(1, 3, -1)).toBe(0)

    expect(clampSearchIndex(5, 3)).toBe(2)
    expect(clampSearchIndex(-2, 3)).toBe(0)
    expect(clampSearchIndex(0, 0)).toBe(-1)

    expect(formatSearchCount(1, 7)).toBe('2 / 7')
    expect(formatSearchCount(0, 0)).toBe('0 / 0')
    expect(formatSearchCount(-1, 0)).toBe('0 / 0')
  })

  test('detects folded diff lines accurately across desktop and compact limits', () => {
    const lines = largeDiff('needle', 24).split('\n')
    expect(isDiffLineFolded(lines, 5, { total: 18 })).toBe(false)
    expect(isDiffLineFolded(lines, 20, { total: 18 })).toBe(true)
    expect(isDiffLineFolded(lines, 12, { body: 8 })).toBe(false)
    expect(isDiffLineFolded(lines, 13, { body: 8 })).toBe(true)
  })
})

describe('searchTranscriptBlocks', () => {
  test('searches across user messages, assistant prose, code blocks, folded diffs, tools, bash, summaries, and notes', () => {
    const fencedDiff = largeDiff('QuantumToken', 24)
    const editDiff = largeDiff('QuantumToken', 32)
    const messages: Array<AgentMessage> = [
      {
        role: 'user',
        content: 'Please inspect quantumToken in the repo',
        timestamp: 1,
      },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'Checking QuantumToken references first' },
          { type: 'toolCall', id: 'call-read', name: 'read', arguments: { path: 'src/quantumToken.ts' } },
          { type: 'toolCall', id: 'call-edit', name: 'edit', arguments: { path: 'src/example.ts' } },
        ],
        stopReason: 'toolUse',
        timestamp: 2,
      },
      {
        role: 'toolResult',
        toolCallId: 'call-read',
        toolName: 'read',
        content: [{ type: 'text', text: 'export const quantumToken = 42' }],
        isError: false,
        timestamp: 3,
      },
      {
        role: 'toolResult',
        toolCallId: 'call-edit',
        toolName: 'edit',
        content: [{ type: 'text', text: 'updated' }],
        details: { patch: editDiff },
        isError: false,
        timestamp: 4,
      },
      {
        role: 'assistant',
        content: [
          {
            type: 'text',
            text: [
              'Found `QuantumToken` and [visible label](https://example.com/QuantumToken-hidden-url).',
              '',
              '```ts',
              'const fromCode = "QUANTUMTOKEN"',
              '```',
              '',
              '```diff',
              fencedDiff,
              '```',
            ].join('\n'),
          },
        ],
        stopReason: 'stop',
        timestamp: 5,
      },
      {
        role: 'bashExecution',
        command: 'rg quantumToken',
        output: 'src/example.ts:1:quantumToken\n',
        exitCode: 0,
        cancelled: false,
        truncated: false,
        timestamp: 6,
      },
      {
        role: 'compactionSummary',
        summary: 'Earlier turn discussed quantumToken migration.',
        tokensBefore: 1000,
        timestamp: 7,
      },
    ]

    const view = createSessionView({ messages })
    const blocks = blocksOf(view)
    const matches = searchTranscriptBlocks(blocks, 'quantumtoken')

    expect(matches.map((m) => m.source)).toEqual([
      'user',
      'thinking',
      'tool-name',
      'tool-output',
      'diff',
      'assistant',
      'code',
      'diff',
      'bash',
      'bash',
      'summary',
    ])

    // Multi-item trace requires expanding both outer trace and inner step for thinking/output/diff,
    // while tool-name/target only requires expanding the outer trace.
    const thinkingHit = matches[1]
    expect(thinkingHit.expand).toMatchObject({ trace: true, step: true, diff: false })

    const toolTargetHit = matches[2]
    expect(toolTargetHit.expand).toMatchObject({ trace: true, step: false, stepId: 'call-read', diff: false })

    const toolOutputHit = matches[3]
    expect(toolOutputHit.expand).toMatchObject({ trace: true, step: true, stepId: 'call-read', diff: false })

    const toolDiffHit = matches[4]
    expect(toolDiffHit.expand).toMatchObject({ trace: true, step: true, stepId: 'call-edit', diff: true })

    // Assistant prose ignores hidden markdown URLs, keeping visible match count exact.
    const assistantHit = matches[5]
    expect(assistantHit.slot).toBe('prose')
    expect(assistantHit.occurrence).toBe(0)

    const codeHit = matches[6]
    expect(codeHit.expand).toMatchObject({ trace: false, diff: false, codeBlockIndex: 0 })

    const fencedDiffHit = matches[7]
    expect(fencedDiffHit.expand).toMatchObject({ trace: false, diff: true, codeBlockIndex: 1 })

    const summaryHit = matches[10]
    expect(summaryHit.expand).toMatchObject({ summary: true, trace: false, diff: false })
  })

  test('single-thought trace only expands outer trace, and visible diff header does not force diff expansion', () => {
    const blocks: Array<Block> = [
      {
        kind: 'trace',
        id: 'trace-t1',
        items: [{ kind: 'thinking', step: { id: 't1', text: 'Inspect soloAlpha', streaming: false } }],
      },
      {
        kind: 'text',
        id: 'm1',
        streaming: false,
        text: [
          '```diff',
          'diff --git a/soloAlpha.ts b/soloAlpha.ts',
          '--- a/soloAlpha.ts',
          '+++ b/soloAlpha.ts',
          '@@ -1,2 +1,2 @@',
          '-old',
          '+new',
          '```',
        ].join('\n'),
      },
    ]

    const matches = searchTranscriptBlocks(blocks, 'soloalpha')
    expect(matches.length).toBeGreaterThanOrEqual(2)
    expect(matches[0].expand).toMatchObject({ blockId: 'trace-t1', trace: true, step: false })
    expect(matches[1].expand).toMatchObject({ blockId: 'm1', trace: false, diff: false, codeBlockIndex: 0 })
  })

  test('matches tool names directly (e.g. bash/read) inside collapsed traces', () => {
    const blocks: Array<Block> = [
      {
        kind: 'trace',
        id: 'trace-call-1',
        items: [
          {
            kind: 'tool',
            step: {
              id: 'call-1',
              name: 'bash',
              args: { command: 'echo ok' },
              status: 'done',
              output: { content: [{ type: 'text', text: 'ok' }] },
            },
          },
        ],
      },
    ]

    const matches = searchTranscriptBlocks(blocks, 'bash')
    expect(matches).toHaveLength(1)
    expect(matches[0]).toMatchObject({
      source: 'tool-name',
      slot: 'tool-name:call-1',
      expand: { blockId: 'trace-call-1', stepId: 'call-1', trace: true, step: false, diff: false },
    })
  })
})
