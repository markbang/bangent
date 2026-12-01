import { expect, test } from 'bun:test'
import type { AssistantMessage } from '@bangent/protocol'
import { cacheHitRate, contextText, formatCost, formatTokens, outputSpeed } from '../src/chat/usage'

test('token counts stay short and readable', () => {
  expect(formatTokens(999)).toBe('999')
  expect(formatTokens(1000)).toBe('1k')
  expect(formatTokens(1200)).toBe('1.2k')
  expect(formatTokens(48_200)).toBe('48k')
  expect(formatTokens(200_000)).toBe('200k')
  expect(formatTokens(1_200_000)).toBe('1.2M')
  expect(formatTokens(1_000_000)).toBe('1M')
})

test('cost keeps four decimals below a cent', () => {
  expect(formatCost(0.003)).toBe('$0.0030')
  expect(formatCost(0.12)).toBe('$0.12')
})

test('context reads as a count, a percentage and a full description', () => {
  expect(contextText({ tokens: 48_200, contextWindow: 200_000, percent: 24.1 })).toEqual({
    full: '48k / 200k',
    percent: '24%',
    label: 'Context: 48,200 of 200,000 tokens (24%)',
  })
  expect(contextText({ tokens: null, contextWindow: 200_000, percent: null })).toEqual({
    full: '— / 200k',
    percent: '—',
    label: 'Context: waiting for the next response (200,000 tokens)',
  })
})

test('cache hit rate compares cached reads with everything the model read', () => {
  expect(cacheHitRate({ input: 200, output: 0, cacheRead: 800, cacheWrite: 0, total: 1000 })).toBe(80)
  expect(cacheHitRate({ input: 100, output: 0, cacheRead: 0, cacheWrite: 900, total: 1000 })).toBe(0)
  expect(cacheHitRate({ input: 0, output: 500, cacheRead: 0, cacheWrite: 0, total: 500 })).toBeNull()
})

const reply = (timestamp: number, output: number): AssistantMessage => ({
  role: 'assistant',
  content: [{ type: 'text', text: 'ok' }],
  usage: { input: 10, output, cacheRead: 0, cacheWrite: 0, totalTokens: 10 + output, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  stopReason: 'stop',
  timestamp,
})

test('speed is the newest turn output over the time the server measured for it', () => {
  expect(outputSpeed({ turns: [{ timestamp: 1000, durationMs: 2000 }], messages: [reply(1000, 400)] })).toBe(200)
  expect(
    outputSpeed({
      turns: [{ timestamp: 1000, durationMs: 2000 }, { timestamp: 9000, durationMs: 4000 }],
      messages: [reply(1000, 400), reply(5000, 100), reply(9000, 300)],
    }),
  ).toBe(100)
})

test('speed waits for a turn that reported output', () => {
  expect(outputSpeed({ turns: [], messages: [] })).toBeUndefined()
  expect(outputSpeed({ turns: [{ timestamp: 1000, durationMs: 2000 }], messages: [] })).toBeUndefined()
  expect(outputSpeed({ turns: [{ timestamp: 1000, durationMs: 0 }], messages: [reply(1000, 10)] })).toBeUndefined()
})
