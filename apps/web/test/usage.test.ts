import { expect, test } from 'bun:test'
import { cacheHitRate, contextText, formatCost, formatTokens } from '../src/chat/usage'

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
