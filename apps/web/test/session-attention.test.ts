import type { SessionListEntry } from '@bangent/sdk'
import { expect, test } from 'bun:test'
import { sessionStatus, watchResult } from '../src/chat/session-attention'
import { translator } from '../src/i18n/translate'

const row: SessionListEntry = { id: 'chat', title: 'Chat', project: '.', updatedAt: 0, hasMessages: true, running: false }

const fail = (error: unknown) => {throw error}

class Tab extends EventTarget {
  defaultView = new EventTarget()
  focused = true
  hasFocus() {return this.focused}
  visibilityState: DocumentVisibilityState = 'hidden'
  enterTail: () => void = () => {}
  observe = (read: () => void) => {
    this.enterTail = read
    return () => {this.enterTail = () => {}}
  }
  show(state: DocumentVisibilityState) {
    this.visibilityState = state
    this.dispatchEvent(new Event('visibilitychange'))
  }
}

test('waiting overrides running and unread; settled rows distinguish replies and failures in both locales', () => {
  const running = { ...row, running: true }
  expect(sessionStatus(row)).toBeUndefined()
  expect(sessionStatus(running)).toBe('running')
  for (const outcome of ['reply', 'error'] as const) {
    const result = { id: 'new', outcome }
    expect(sessionStatus({ ...running, waiting: true, result })).toBe('waiting')
    expect(sessionStatus({ ...row, result })).toBe(outcome)
  }
  for (const locale of ['en', 'zh'] as const) {
    const t = translator(locale)
    expect(new Set([t('nav.waiting'), t('nav.running'), t('nav.reply'), t('nav.error')]).size).toBe(4)
  }
})

test('a visible deep link waits for its own delivered result, without a list entry', () => {
  const page = new Tab()
  page.show('visible')
  const calls: Array<string> = []
  const ack = async (id: string, resultId: string) => {calls.push(`${id}:${resultId}`)}
  watchResult(page, 'deep', undefined, page.observe, ack, fail)
  page.enterTail()
  expect(calls).toEqual([])
  const stop = watchResult(page, 'deep', 'delivered', page.observe, ack, fail)
  expect(calls).toEqual([])
  page.enterTail()
  expect(calls).toEqual(['deep:delivered'])
  stop?.()
})

test('returning acknowledges only the still-open transcript and only once', () => {
  const page = new Tab()
  const calls: Array<string> = []
  const ack = async (id: string, resultId: string) => {calls.push(`${id}:${resultId}`)}
  const close = watchResult(page, 'previous', 'a', page.observe, ack, fail)
  close?.()
  const stop = watchResult(page, 'current', 'b', page.observe, ack, fail)
  page.show('visible')
  const stale = page.enterTail
  page.show('hidden')
  stale()
  page.show('visible')
  stale()
  expect(calls).toEqual([])
  page.enterTail()
  page.show('hidden')
  page.show('visible')
  page.enterTail()
  expect(calls).toEqual(['current:b'])
  stop?.()
})

test('opening search or restoring history cancels a queued tail observation', () => {
  const page = new Tab()
  page.show('visible')
  let calls = 0
  const ack = async () => {calls++}
  const stop = watchResult(page, 'chat', 'result', page.observe, ack, fail)
  const stale = page.enterTail
  stop?.()
  stale()
  expect(calls).toBe(0)
  const close = watchResult(page, 'chat', 'result', page.observe, ack, fail)
  expect(calls).toBe(0)
  page.enterTail()
  expect(calls).toBe(1)
  close?.()
})

test('an unsuccessful acknowledgement can retry on the next visible visit', async () => {
  const page = new Tab()
  let attempts = 0
  const errors: Array<unknown> = []
  const stop = watchResult(page, 'chat', 'a', page.observe, async () => {
    if (++attempts === 1) {throw new Error('offline')}
  }, (error) => errors.push(error))
  page.show('visible')
  page.enterTail()
  await Promise.resolve()
  expect(errors).toHaveLength(1)
  page.show('hidden')
  expect(attempts).toBe(1)
  page.show('visible')
  page.enterTail()
  expect(attempts).toBe(2)
  stop?.()
})

test('losing window focus invalidates a queued read even if the tab stays visible', () => {
  const page = new Tab()
  page.show('visible')
  let calls = 0
  const stop = watchResult(page, 'chat', 'result', page.observe, async () => {calls++}, fail)
  const stale = page.enterTail
  page.focused = false
  page.defaultView.dispatchEvent(new Event('blur'))
  stale()
  page.enterTail()
  expect(calls).toBe(0)
  page.focused = true
  page.defaultView.dispatchEvent(new Event('focus'))
  stale()
  expect(calls).toBe(0)
  page.enterTail()
  expect(calls).toBe(1)
  stop?.()
})
