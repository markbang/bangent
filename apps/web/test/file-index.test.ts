import { expect, test } from 'bun:test'
import { FileIndex, mentionedPath } from '../src/chat/file-index'

test('a mention names a project-relative path, or nothing', () => {
  expect(mentionedPath('/work/app/src/main.ts', '/work/app')).toBe('src/main.ts')
  expect(mentionedPath('./README.md', '/work/app')).toBe('README.md')
  expect(mentionedPath('src/main.ts:12', '/work/app')).toBe('src/main.ts')
  expect(mentionedPath('src/main.ts:12-20', '/work/app')).toBe('src/main.ts')
  expect(mentionedPath('/etc/passwd', '/work/app')).toBeUndefined()
  expect(mentionedPath('https://example.com/a.html', '/work/app')).toBeUndefined()
  expect(mentionedPath('bun run test', '/work/app')).toBeUndefined()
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
