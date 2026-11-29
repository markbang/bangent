import { describe, expect, test } from 'bun:test'
import { relativeSessionTime } from '../src/chat/session-time'

const now = Date.UTC(2026, 10, 29, 12, 0, 0)

describe('session time', () => {
  test('reads as a short, monotonic age', () => {
    expect(relativeSessionTime(now - 20_000, now)).toBe('now')
    expect(relativeSessionTime(now - 12 * 60_000, now)).toBe('12m')
    expect(relativeSessionTime(now - 3 * 60 * 60_000, now)).toBe('3h')
    expect(relativeSessionTime(now - 4 * 24 * 60 * 60_000, now)).toBe('4d')
  })

  test('a session from another week shows its date', () => {
    expect(relativeSessionTime(now - 10 * 24 * 60 * 60_000, now)).toMatch(/Nov/)
  })
})
