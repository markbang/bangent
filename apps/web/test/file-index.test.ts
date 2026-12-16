import { expect, test } from 'bun:test'
import type { AgentMessage, ToolResultMessage } from '@bangent/sdk'
import { changedPreview, FileIndex, mentionedPath } from '../src/chat/file-index'

test('a mention names a project-relative path, or nothing', () => {
  expect(mentionedPath('/work/app/src/main.ts', '/work/app')).toBe('src/main.ts')
  expect(mentionedPath('./README.md', '/work/app')).toBe('README.md')
  expect(mentionedPath('src/main.ts:12', '/work/app')).toBe('src/main.ts')
  expect(mentionedPath('src/main.ts:12-20', '/work/app')).toBe('src/main.ts')
  expect(mentionedPath('/etc/passwd', '/work/app')).toBeUndefined()
  expect(mentionedPath('https://example.com/a.html', '/work/app')).toBeUndefined()
  expect(mentionedPath('bun run test', '/work/app')).toBeUndefined()
})

test('only new successful results for the matching call and project path invalidate a preview', () => {
  const cwd = '/work/app'
  const path = '南区/交付/周报 1.md'
  const names = ['edit', 'write', 'read']
  const call = (file: string): AgentMessage => ({
    role: 'assistant', timestamp: 1, stopReason: 'toolUse',
    content: names.map((name, id) => ({ type: 'toolCall', name, id: String(id), arguments: { path: file } })),
  })
  const result = (id: number, isError = false): ToolResultMessage => ({
    role: 'toolResult', toolCallId: String(id), toolName: names[id], isError, content: [], timestamp: 2,
  })
  const changed = (messages: Array<AgentMessage>, from = 10) => changedPreview({ cwd, base: 10, messages }, path, from)
  expect(changed([call(`@./${path}`), result(2), result(0)], 12)).toBe(true)
  expect(changed([call(`${cwd}/${path}`), result(1)])).toBe(true)
  expect(changed([call(`${cwd}2/${path}`), result(1)])).toBe(false)
  expect(changed([call(path.replace('南区', '北区')), result(0)])).toBe(false)
  expect(changed([call(path), result(0, true), result(2)])).toBe(false)
  expect(changed([call(path), { ...result(1), toolName: 'edit' }])).toBe(false)
  expect(changed([call(path), result(0)], 12)).toBe(false)
})

test('mentions are checked in one batch, and missing files again after a run', async () => {
  const asked: Array<Array<string>> = []
  let present = ['a.ts']
  const index = new FileIndex(async (paths) => { asked.push(paths); return paths.filter((path) => present.includes(path)) })
  let changes = 0
  index.subscribe(() => changes++)
  index.ask('a.ts')
  index.ask('b.ts')
  index.ask('a.ts')
  await Bun.sleep(0)
  expect(asked).toEqual([['a.ts', 'b.ts']])
  expect([index.has('a.ts'), index.has('b.ts'), changes]).toEqual([true, false, 1])

  present = ['a.ts', 'b.ts']
  index.recheck()
  await Bun.sleep(0)
  expect(asked.at(-1)).toEqual(['b.ts'])
  expect([index.has('b.ts'), changes]).toEqual([true, 2])
})
