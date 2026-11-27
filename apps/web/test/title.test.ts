import { describe, expect, test } from 'bun:test'
import { fallbackSessionTitle, fallbackTitleFromMessages, makeSessionTitle } from '../server/sessions/title'

describe('makeSessionTitle', () => {
  test('English past eight words is cut after the eighth with an ellipsis', () => {
    expect(makeSessionTitle('please refactor the session store so that titles persist across restarts')).toBe(
      'please refactor the session store so that titles…',
    )
  })

  test('Chinese counts one word per character', () => {
    expect(makeSessionTitle('帮我重构会话存储让标题在重启后保留')).toBe('帮我重构会话存储…')
  })

  test('mixed CJK and English keep their text exactly', () => {
    expect(makeSessionTitle('用React写一个Todo应用，支持拖拽排序')).toBe('用React写一个Todo应用…')
    expect(makeSessionTitle('fix the auth.ts bug 今天')).toBe('fix the auth.ts bug 今天')
  })

  test('newlines and runs of spaces collapse to one space', () => {
    expect(makeSessionTitle('  first line\n\nsecond\t\tline   ')).toBe('first line second line')
  })

  test('exactly eight words has no ellipsis', () => {
    expect(makeSessionTitle('one two three four five six seven eight')).toBe('one two three four five six seven eight')
    expect(makeSessionTitle('一二三四五六七八')).toBe('一二三四五六七八')
  })

  test('empty and whitespace-only text has no title', () => {
    expect(makeSessionTitle('')).toBeNull()
    expect(makeSessionTitle(' \n\t ')).toBeNull()
  })

  test('CJK punctuation separates words and is not counted', () => {
    expect(makeSessionTitle('你好，世界！今天、明天。')).toBe('你好，世界！今天、明天。')
    expect(makeSessionTitle('「标题」《测试》：一二三四五')).toBe('「标题」《测试》：一二三四…')
    expect(makeSessionTitle('alpha，beta，gamma，delta，epsilon，zeta，eta，theta，iota')).toBe(
      'alpha，beta，gamma，delta，epsilon，zeta，eta，theta…',
    )
  })

  test('inner punctuation of a kept word stays', () => {
    expect(makeSessionTitle("don't break e.g. v1.2.3 or src/app.ts, okay? more words here")).toBe(
      "don't break e.g. v1.2.3 or src/app.ts, okay? more…",
    )
  })
})

describe('fallbackSessionTitle', () => {
  test('keeps the first 40 code points without an ellipsis or word breaking', () => {
    expect(fallbackSessionTitle('a'.repeat(39) + 'bcdef')).toBe('a'.repeat(39) + 'b')
    expect(fallbackSessionTitle('short text')).toBe('short text')
  })

  test('normalizes whitespace first', () => {
    expect(fallbackSessionTitle('  first line\n\nsecond\t\tline   ')).toBe('first line second line')
  })

  test('blank text has no title', () => {
    expect(fallbackSessionTitle('')).toBeNull()
    expect(fallbackSessionTitle(' \n\t ')).toBeNull()
  })

  test('counts CJK and astral characters as one code point each', () => {
    expect(fallbackSessionTitle('帮'.repeat(45))).toBe('帮'.repeat(40))
    expect(fallbackSessionTitle('😀'.repeat(41))).toBe('😀'.repeat(40))
  })
})

describe('fallbackTitleFromMessages', () => {
  test('uses the first user message text, then its file name, then Message', () => {
    expect(
      fallbackTitleFromMessages([
        { role: 'assistant', parts: [{ type: 'text', text: 'hello' }] },
        { role: 'user', parts: [{ type: 'text', text: 'one' }, { type: 'file', filename: 'a.md' }, { type: 'text', text: 'two' }] },
      ]),
    ).toBe('one two')
    expect(fallbackTitleFromMessages([{ role: 'user', parts: [{ type: 'text', text: '  ' }, { type: 'file', filename: 'notes.md' }] }])).toBe('notes.md')
    expect(fallbackTitleFromMessages([{ role: 'user', parts: [] }])).toBe('Message')
  })

  test('never answers the literal Untitled', () => {
    expect(fallbackTitleFromMessages([{ role: 'user', parts: [{ type: 'text', text: ' Untitled ' }] }])).toBe('Message')
    expect(fallbackTitleFromMessages([{ role: 'user', parts: [{ type: 'file', filename: 'Untitled' }] }])).toBe('Message')
    expect(fallbackTitleFromMessages([{ role: 'user', parts: [{ type: 'text', text: 'Untitled draft' }] }])).toBe('Untitled draft')
  })
})
