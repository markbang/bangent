import { describe, expect, test } from 'bun:test'
import { compiler, RuleType } from 'markdown-to-jsx/react'
import { analyzeStreamingMarkdown } from '../src/chat/markdown-stream'

function parsedCodeBlocks(markdown: string, streaming: boolean): Array<{ lang: string | undefined; text: string }> {
  const blocks: Array<{ lang: string | undefined; text: string }> = []
  void compiler(analyzeStreamingMarkdown(markdown, streaming).text, {
    forceBlock: true,
    disableParsingRawHTML: true,
    preserveFrontmatter: true,
    wrapper: null,
    optimizeForStreaming: streaming,
    renderRule(next, node) {
      if (node.type === RuleType.codeBlock) {
        blocks.push({ lang: node.lang, text: node.text })
      }
      return next()
    },
  })
  return blocks
}

describe('streaming markdown code fence stabilization', () => {
  test('leaves plain prose and closed fences untouched', () => {
    const prose = 'Hello world with `inline` code.'
    expect(analyzeStreamingMarkdown(prose, true)).toEqual({
      text: prose,
      hasUnclosedFence: false,
      unclosedLanguage: undefined,
      strippedPartialClose: false,
    })

    const closed = 'Intro\n\n```ts\nconst answer = 42\n```\n\nDone.'
    expect(analyzeStreamingMarkdown(closed, true)).toEqual({
      text: closed,
      hasUnclosedFence: false,
      unclosedLanguage: undefined,
      strippedPartialClose: false,
    })
  })

  test('produces identical normalized text and AST across unclosed, partial-close, and closed streaming frames', () => {
    const frames = [
      'Intro\n\n```ts\nconst answer = 42',
      'Intro\n\n```ts\nconst answer = 42\n',
      'Intro\n\n```ts\nconst answer = 42\n`',
      'Intro\n\n```ts\nconst answer = 42\n``',
      'Intro\n\n```ts\nconst answer = 42\n```',
    ]

    const normalized = frames.map((frame) => analyzeStreamingMarkdown(frame, true).text)
    expect(new Set(normalized).size).toBe(1)
    expect(normalized[0]).toBe('Intro\n\n```ts\nconst answer = 42\n```')

    for (const frame of frames) {
      expect(parsedCodeBlocks(frame, true)).toEqual([{ lang: 'ts', text: 'const answer = 42' }])
    }
    expect(parsedCodeBlocks(frames[4], false)).toEqual([{ lang: 'ts', text: 'const answer = 42' }])
  })

  test('handles opening fence without newline yet and tilde fences cleanly', () => {
    const openingOnly = analyzeStreamingMarkdown('```ts', true)
    expect(openingOnly).toEqual({
      text: '```ts\n```',
      hasUnclosedFence: true,
      unclosedLanguage: 'ts',
      strippedPartialClose: false,
    })
    expect(parsedCodeBlocks('```ts', true)).toEqual([{ lang: 'ts', text: '' }])

    const tildePartial = analyzeStreamingMarkdown('~~~python\ndef hi():\n  return 1\n~~', true)
    expect(tildePartial).toEqual({
      text: '~~~python\ndef hi():\n  return 1\n~~~',
      hasUnclosedFence: true,
      unclosedLanguage: 'python',
      strippedPartialClose: true,
    })
    expect(parsedCodeBlocks('~~~python\ndef hi():\n  return 1\n~~', true)).toEqual([
      { lang: 'python', text: 'def hi():\n  return 1' },
    ])
  })

  test('preserves inner 3-backtick fences inside 4-backtick outer markdown fences', () => {
    const nested = '````markdown\n```ts\nconst x = 1\n```'
    const analysis = analyzeStreamingMarkdown(nested, true)
    expect(analysis.hasUnclosedFence).toBe(true)
    expect(analysis.strippedPartialClose).toBe(false)
    expect(analysis.text).toBe('````markdown\n```ts\nconst x = 1\n```\n````')
    expect(parsedCodeBlocks(nested, true)).toEqual([
      { lang: 'markdown', text: '```ts\nconst x = 1\n```' },
    ])
  })

  test('normalizes CRLF and closes aborted unclosed fences even after streaming stops', () => {
    const aborted = '```diff\r\n-old\r\n+new'
    const analysis = analyzeStreamingMarkdown(aborted, false)
    expect(analysis).toEqual({
      text: '```diff\n-old\n+new\n```',
      hasUnclosedFence: true,
      unclosedLanguage: 'diff',
      strippedPartialClose: false,
    })
  })
})
