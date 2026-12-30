import { expect, test } from 'bun:test'
import { createSessionView } from '@bangent/sdk'
import type { ProjectMemoryResult, ProjectMemorySource } from '@bangent/sdk'
import { sourceLink } from '../src/chat/first-memory'
import { memoryFact, memoryGroups, readablePrompt } from '../src/chat/memory-text'
import { inventory, memoryChange, memoryReceipt } from '../src/chat/project-memory'
import { blocksOf } from '../src/chat/transcript'

const venue = { source: '/s/visit', at: 2, title: 'Decision: 场地踏勘', excerpt: 'Decision: 北门集合', integrated: true }
const time = { source: '/s/rota', at: 1, title: '[[project_default: {"text":"早班排班"}]]', excerpt: 'Decision: 08:35', integrated: false }
const summary = `v1
## User Profile
Not established.
## User preferences
- 简明扼要
## General Tips
- **Decision:** 只带纸票
## What's in Memory
### 书展
#### 2026-12-01
- rollout_summaries/visit.md — Decision: 北门集合; thread_id=visit
### Older Memory Topics
- 冬季市集`

test('summary sections use natural labels and retain facts, chronology, and literal version numbers', () => {
  expect([...memoryGroups(summary)]).toEqual([
    ['memory.habits', ['简明扼要']], ['memory.tips', ['只带纸票']],
    ['memory.summary', ['书展', '2026-12-01', '北门集合']], ['memory.older', ['冬季市集']],
  ])
  expect(memoryFact('[[decision: Decision: Meet at Hall v1]]')).toBe('Meet at Hall v1')
  expect(memoryFact('Decision: Use v1.2 for this project\n\n## Quality\nNo regressions')).toBe('Use v1.2 for this project\nQuality\nNo regressions')
  expect(memoryFact('## User Profile\n\n## What’s in Memory\n')).toBe('')
  expect(memoryFact('v1 ## User Profile ## General Tips ## What’s in Memory Decision: 早班')).toBe('早班')
  expect(memoryFact('[[project_default: {"action":"add"…\nDecision: 真实决定')).toBe('真实决定')
  expect(readablePrompt('v1 ## User Profile ## User preferences ## General Tips ## What’s in Memory Decision: 早班')).toBe('早班')
})

test('labels and reader descriptions strip wrappers without inventing a destination or losing nearby prose', () => {
  expect(sourceLink(venue, '未命名')).toEqual({ href: '/s/visit', title: '场地踏勘' })
  expect(sourceLink(time, '未命名')).toEqual({ href: '/s/rota', title: '早班排班' })
  expect(readablePrompt('行程 [[follow_up: {"action":"digest"}]]周报')).toBe('行程 周报')
  expect(readablePrompt('早班 [[project_default: {"action":"add","text":"截断…')).toBe('早班')
  expect(sourceLink({ ...venue, title: '[[project_default: {"action":"add"}]]' }, '未命名')?.title).toBe('未命名')
  for (const text of ['Decision making', 'v1 versus v2', 'Use `project_default`', 'A Decision: stay', '[[notes: v1]]', '发版 v1 并测试']) {
    expect(readablePrompt(text)).toBe(text)
  }
  const question = 'Explain [[project_default: {"action":"add"}]] in a code example.'
  const answer = '```text\nv1\n## User Profile\nDecision: send [[project_default: {"text":"hello"}]]\n```'
  const blocks = blocksOf(createSessionView({ messages: [
    { role: 'user', timestamp: 1, content: question },
    { role: 'assistant', timestamp: 2, stopReason: 'stop', content: [{ type: 'text', text: answer }] },
  ] }))
  expect(blocks).toMatchObject([{ kind: 'user', text: question }, { kind: 'text', text: answer }])
})

function result(sources: Array<ProjectMemorySource>, revision = 'first', text = summary): ProjectMemoryResult {
  return { status: 'available', revision, memory: { summary: text, sources } }
}

test('one action per real source, bound to the reviewed entry; a response must prove the change', () => {
  const second = { ...venue, at: 3, excerpt: 'Decision: 先领胸牌' }
  const current = inventory(result([second, venue, time]))
  if (typeof current === 'string') {throw new Error('Missing sources')}
  expect(current.sources).toHaveLength(2)
  expect(memoryFact(current.sources[0].excerpt)).toBe('先领胸牌\n北门集合')
  expect(second.excerpt).toBe('Decision: 先领胸牌')
  expect(() => memoryChange(current, venue)).toThrow()
  const forget = memoryChange(current, current.sources[0])
  expect(forget).toEqual({ action: 'forget', revision: 'first', source: venue.source, confirmed: true })
  for (const invalid of [result([venue]), result([time], 'second'), result([venue], 'second', ''), result([time], 'first', '')]) {
    expect(() => memoryReceipt(invalid, forget)).toThrow()
  }
  const next = memoryReceipt(result([time], 'second', ''), forget)
  if (next === 'empty') {throw new Error('Missing remaining source')}
  expect(next.sources).toEqual([time])
  const clear = memoryChange(next, 'clear')
  expect(clear).toEqual({ action: 'clear', revision: 'second', confirmed: true })
  expect(() => memoryReceipt(result([time], 'third', ''), clear)).toThrow()
  expect(() => memoryReceipt({ status: 'untrusted' }, clear)).toThrow()
  expect(memoryReceipt({ status: 'empty' }, clear)).toBe('empty')
})

test('missing trust, version, or canonical source cannot become a review or a write', () => {
  expect(inventory({ status: 'untrusted' })).toBe('untrusted')
  expect(inventory({ status: 'empty' })).toBe('empty')
  expect(() => inventory(result([venue], ''))).toThrow()
  for (const source of ['/s/old?project=x', '/s/old/', '/s/../wrong', '//example.test/s/old']) {
    expect(() => inventory(result([venue, { ...time, source }]))).toThrow()
  }
})
