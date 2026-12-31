import { expect, test } from 'bun:test'
import type { SessionSummary } from '@bangent/sdk'
import { createArchiveWrites } from '../src/chat/use-session-list'

const chat = { id: 'one', title: 'Ferry times', project: 'app' }

function holdReplies() {
  const archive = Promise.withResolvers<SessionSummary>()
  const restore = Promise.withResolvers<SessionSummary>()
  const permission = new AbortController()
  const sent: Array<[string, boolean]> = []
  const writes = createArchiveWrites((id, value) => {
    sent.push([id, value])
    return value ? archive.promise : restore.promise
  })
  const rail = { archived: false, busy: false }
  const set = (target: boolean) => writes.set(chat.id, target, rail.archived, permission.signal, (value, ids) => {
    rail.archived = value
    rail.busy = ids.has(chat.id)
  })
  return { archive, restore, permission, sent, writes, rail, set }
}

for (const echo of ['before restore', 'between replies', 'after both replies']) {
  test(`immediate restore wins with the archive upsert ${echo}`, async () => {
    const { archive, restore, sent, writes, rail, set } = holdReplies()
    const before = writes.revision()
    const first = set(true)
    await set(true)
    if (echo === 'before restore') {expect(writes.observe(chat.id, true)).toBe(true)}
    const second = set(false)
    await set(false)
    expect(sent).toEqual([['one', true]])
    expect(rail).toEqual({ archived: false, busy: true })
    archive.resolve({ ...chat, archived: true })
    await first
    expect(writes.revision()).toBeUndefined()
    expect(sent).toEqual([['one', true], ['one', false]])
    expect(rail).toEqual({ archived: false, busy: true })
    if (echo === 'between replies') {expect(writes.observe(chat.id, true)).toBe(false)}
    restore.resolve(chat)
    await second
    expect(rail).toEqual({ archived: false, busy: false })
    expect(writes.revision()).not.toBe(before)
    if (echo === 'after both replies') {expect(writes.observe(chat.id, true)).toBe(false)}
    expect(writes.observe(chat.id, false)).toBe(false)
    expect(writes.observe(chat.id, true)).toBe(true)
  })
}

test('a failed restore reports the error and rolls back to the confirmed archive', async () => {
  const { archive, restore, rail, set } = holdReplies()
  const first = set(true)
  const second = set(false)
  archive.resolve({ ...chat, archived: true })
  await first
  restore.reject(new Error('Failed to fetch'))
  await expect(second).rejects.toThrow('Failed to fetch')
  expect(rail).toEqual({ archived: true, busy: false })
})

test('another chat writes independently and a retired permission cannot send the queued restore', async () => {
  const { archive, restore, permission, sent, writes, set } = holdReplies()
  const first = set(true)
  const second = set(false)
  const other = writes.set('two', false, true, permission.signal, () => {})
  restore.resolve({ ...chat, id: 'two' })
  await other
  permission.abort(new Error('Login changed'))
  archive.resolve({ ...chat, archived: true })
  await first
  await expect(second).rejects.toThrow('Login changed')
  expect(sent).toEqual([['one', true], ['two', false]])
})
