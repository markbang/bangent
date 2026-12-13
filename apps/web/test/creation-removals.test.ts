import { expect, test } from 'bun:test'
import { createRemovalTracker } from '../src/chat/use-session-list'

test('only an exact removal during creation makes a late cleanup redundant', () => {
  const tracker = createRemovalTracker()
  const app = tracker.begin()
  const zoo = tracker.begin()
  tracker.record({ type: 'remove', id: 'old-zoo' })
  expect(app('app')).toBe(false)
  expect(zoo('old-zoo')).toBe(true)

  const late = tracker.begin()
  tracker.record({ type: 'remove', id: 'old-zoo' })
  expect(late('new-zoo')).toBe(false)
  expect(tracker.begin()('old-zoo')).toBe(false)
})

test('a restored row or a break in the list stream cancels removal evidence', () => {
  const tracker = createRemovalTracker()
  const restored = tracker.begin()
  tracker.record({ type: 'remove', id: 'one' })
  tracker.record({ type: 'upsert', session: { id: 'one', title: '', project: 'app', hasMessages: false, running: false, updatedAt: 1 } })
  expect(restored('one')).toBe(false)
  const interrupted = tracker.begin()
  tracker.record({ type: 'remove', id: 'two' })
  tracker.clear()
  expect(interrupted('two')).toBe(false)
})
