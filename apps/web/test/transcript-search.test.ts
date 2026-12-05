import { expect, test } from 'bun:test'
import type { AgentMessage, SessionSearchHit } from '@bangent/sdk'
import { locateHistoryHit, scanHistory, searchNeedsSnapshot } from '../src/chat/history-search'
import type { HistorySearchClient } from '../src/chat/history-search'

const scope = { sessionId: 'old-chat', traceEpoch: 'host-2', query: 'needle' }
const hit: SessionSearchHit = { messageIndex: 80, contentIndex: 0, matchIndex: 0, field: 'text', offset: 0, length: 6, before: 'host:81' }
const missing = () => Promise.reject(new Error('Unexpected request'))
const signal = () => new AbortController().signal
const rejectBatch = () => {throw new Error('Published a stale response')}

test('uses the exact opaque continuation even through an empty page', async () => {
  const client: HistorySearchClient = {
    history: missing,
    async search(id, body) {
      expect(id).toBe(scope.sessionId)
      expect(body.query).toBe(scope.query)
      expect(body.view).toBe('compact')
      if (body.cursor === undefined) {return { traceEpoch: scope.traceEpoch, hits: [], next: 'opaque' }}
      expect(body.cursor).toBe('opaque')
      return { traceEpoch: scope.traceEpoch, hits: [hit], next: null }
    },
  }
  const results: Array<unknown> = []
  await scanHistory(client, scope, signal(), (hits, done) => results.push({ hits, done }))
  expect(results).toEqual([{ hits: [hit], done: true }])
})

test('does not publish an out-of-version page or a response that races cancellation', async () => {
  const controller = new AbortController()
  const pending = Promise.withResolvers<Awaited<ReturnType<HistorySearchClient['search']>>>()
  const client: HistorySearchClient = { history: missing, search: () => pending.promise }
  const scan = scanHistory(client, scope, controller.signal, rejectBatch)
  controller.abort()
  pending.resolve({ traceEpoch: scope.traceEpoch, hits: [hit], next: 'must not continue' })
  expect(await scan.catch((error: unknown) => error)).toHaveProperty('name', 'AbortError')
  const obsolete: HistorySearchClient = { history: missing, search: async () => ({ traceEpoch: 'other-version', hits: [hit], next: null }) }
  expect(await scanHistory(obsolete, scope, signal(), rejectBatch).catch(searchNeedsSnapshot)).toBe(true)
})

test('anchors a repeated hit to its original slot instead of a similar neighboring message', async () => {
  const saved: AgentMessage = { role: 'user', timestamp: 1, content: [
    { type: 'text', text: 'needle' },
    { type: 'image', mimeType: 'image/png', data: 'AA==' },
    { type: 'text', text: 'needle needle' },
  ] }
  const client: HistorySearchClient = {
    search: missing,
    async history(id, before, options) {
      expect(id).toBe('old-chat')
      expect(before).toBe('host:81')
      expect(options?.traceEpoch).toBe(scope.traceEpoch)
      expect(options?.compact).toBe(true)
      return { messages: [saved, saved], before: 'host:79' }
    },
  }
  const location = await locateHistoryHit(client, scope, { ...hit, contentIndex: 2, matchIndex: 1, offset: 7 }, signal())
  expect(location.base).toBe(80)
  expect(location.view.messages).toEqual([saved])
  expect(location.highlight.range).toEqual({ start: 14, end: 20 })
  expect(await locateHistoryHit(client, scope, { ...hit, contentIndex: 1 }, signal()).catch(searchNeedsSnapshot)).toBe(true)
})

test('reads folded tool Diff with the same precondition, including when the hit omits a call id', async () => {
  const assistant: AgentMessage = { role: 'assistant', content: [{ type: 'toolCall', id: 'saved-call', name: 'edit', arguments: {} }], stopReason: 'toolUse', timestamp: 1 }
  const stub: AgentMessage = { role: 'toolResult', toolCallId: 'saved-call', toolName: 'edit', content: [], isError: false, timestamp: 2, outputDeferred: true }
  const full: AgentMessage = { ...stub, details: { patch: '+needle' } }
  const reads: Array<string> = []
  const client: HistorySearchClient = {
    search: missing,
    async history(_id, before, options) {
      expect(before).toBe('host:81')
      expect(options?.traceEpoch).toBe(scope.traceEpoch)
      reads.push(options?.compact ? 'compact' : 'full')
      return { messages: [assistant, options?.compact ? stub : full], before: 'host:79' }
    },
  }
  const location = await locateHistoryHit(client, scope, { ...hit, field: 'tool-diff', offset: 1 }, signal())
  expect(reads).toEqual(['compact', 'full'])
  expect(location.base).toBe(79)
  expect(location.view.messages).toEqual([assistant, full])
  expect(location.highlight).toMatchObject({ stepId: 'saved-call', slot: 'tool-diff', diff: true, range: { start: 1, end: 7 } })
})
