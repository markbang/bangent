import { expect, test } from 'bun:test'
import { recentRows } from '../src/chat/recent-edits'

test('recent edits keep server order, distinguish matching names and only link other chats', () => {
  const edits = ['docs/首页.md', 'web/首页.md', '首页.md', 'a.txt', 'b.txt'].map((path, i) => ({
    path, sessionId: String(i), title: `Chat ${i}`,
  }))
  const rows = recentRows(edits, '0')
  expect(rows.map(({ path }) => path)).toEqual(['docs/首页.md', 'web/首页.md', '首页.md', 'a.txt'])
  expect(rows[0]).toEqual({ path: 'docs/首页.md', name: '首页.md', parent: 'docs', source: null })
  expect(rows[1]?.source).toEqual({ sessionId: '1', title: 'Chat 1' })
  expect(rows[2]?.parent).toBe('')
})

test('no recent section for absent or empty history', () => {
  expect(recentRows(undefined, 'a')).toEqual([])
  expect(recentRows([], 'a')).toEqual([])
})
