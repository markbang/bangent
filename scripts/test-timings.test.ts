import { expect, test } from 'bun:test'
import { mergeTimings, readTimings } from './test-timings'

test('merging shard timings keeps each file once, in path order, with the latest time', () => {
  const merged = mergeTimings([
    { version: 1, files: { 'b.test.ts': 2, 'a.test.ts': 3 } },
    { version: 1, files: { 'a.test.ts': 5 } },
  ])
  expect(merged).toEqual({ version: 1, files: { 'a.test.ts': 5, 'b.test.ts': 2 } })
})

test('a timings file of an unknown shape fails instead of being guessed at', () => {
  expect(readTimings({ version: 1, files: { 'a.test.ts': 5 } })).toEqual({ version: 1, files: { 'a.test.ts': 5 } })
  expect(() => readTimings({ version: 2, files: {} })).toThrow('unknown timings version 2')
  expect(() => readTimings({ version: 1, files: { 'a.test.ts': '5' } })).toThrow('a.test.ts has no duration')
})
