import { describe, expect, test } from 'bun:test'
import { makeSessionTitle } from '../server/sessions/title'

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
