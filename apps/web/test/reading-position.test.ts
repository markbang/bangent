import { expect, test } from 'bun:test'
import { readingKey, readPosition, writePosition } from '../src/chat/reading-position'

const owner = 'a'.repeat(64)
const otherOwner = 'b'.repeat(64)
const session = 'session-1'
const revision = 'host-1'
const target = { id: 'm30:1', offset: -34 }
const disabled = () => {throw new DOMException('Access denied', 'SecurityError')}
const numberedKey = (n: number) => readingKey(owner, `session-${n}`, revision)!

function storage() {
  let value: string | null = null
  return {
    getItem: () => value,
    setItem: (_: string, next: string) => {value = next},
  }
}

test('applies a position only in the verified owner, session and transcript revision', () => {
  const local = storage()
  const key = readingKey(owner, session, revision)!
  writePosition(key, target, () => local)
  expect(readPosition(key, () => local)).toEqual(target)
  expect(readPosition(readingKey(otherOwner, session, revision)!, () => local)).toBeUndefined()
  expect(readPosition(readingKey(owner, 'session-2', revision)!, () => local)).toBeUndefined()
  expect(readPosition(readingKey(owner, session, 'new-host-1')!, () => local)).toBeUndefined()
  expect(readingKey(undefined, session, revision)).toBeUndefined()
  expect(readingKey(owner, session, undefined)).toBeUndefined()
  writePosition(key, undefined, () => local)
  expect(readPosition(key, () => local)).toBeUndefined()
})

test('bad or old data, disabled storage and quota errors do not prevent opening the thread', () => {
  const key = readingKey(owner, session, revision)!
  const local = storage()
  for (const invalid of ['{"scrollTop":760}', '[', JSON.stringify([[key, { id: 'm4', offset: 9e30 }]]), JSON.stringify([[key, { id: 'foreign text', offset: 3 }]])]) {
    local.setItem('', invalid)
    expect(readPosition(key, () => local)).toBeUndefined()
  }
  expect(readPosition(key, disabled)).toBeUndefined()
  expect(() => writePosition(key, target, disabled)).not.toThrow()
  const full = () => ({ ...local, setItem: () => {throw new DOMException('Full', 'QuotaExceededError')} })
  expect(() => writePosition(key, target, full)).not.toThrow()
  expect(readPosition(key, () => local)).toBeUndefined()
})

test('retains recent positions without growing with the number of visited threads', () => {
  const local = storage()
  for (let i = 0; i < 300; i++) {writePosition(numberedKey(i), target, () => local)}
  expect(readPosition(numberedKey(0), () => local)).toBeUndefined()
  expect(readPosition(numberedKey(299), () => local)).toEqual(target)
  expect(local.getItem()!.length).toBeLessThan(5000)
})
