import { afterEach, expect, test } from 'bun:test'
import { openDatabase } from '@bangent/internal/database'
import { ntfyConfig, sendNextNotification } from '../src/sessions/notifications'
import { SessionStore } from '../src/sessions/session-store'

const path = `/tmp/bangent-ntfy-${crypto.randomUUID()}.sqlite`
const config = ntfyConfig({ BANGENT_NTFY_URL: 'https://example.com/topic', BANGENT_NTFY_TOKEN: 'test-token' })!
const stores: Array<SessionStore> = []

function start(notifications = true) {
  const db = openDatabase(path)
  db.run("INSERT OR IGNORE INTO users VALUES ('owner', 'owner@example.com', '', 1), ('other', 'other@example.com', '', 2)")
  db.close()
  const store = new SessionStore({ path, notifications })
  stores.push(store)
  return store
}

afterEach(async () => {
  for (const store of stores.splice(0)) {store.close()}
  await Bun.file(path).delete()
})

function settle(store: SessionStore, userId = 'owner') {
  const owner = store.forOwner(userId)
  const { id } = owner.create({ cwd: '/private', title: 'private title' })
  store.markRun(id, true)
  store.markRun(id, false, { id: crypto.randomUUID(), outcome: 'reply' })
  const row = owner.get(id)!
  return { owner, id, resultId: row.result!.id, due: row.updatedAt + 15_000 }
}

test('notifications are opt-in and reject unsafe destinations without echoing them', () => {
  expect(ntfyConfig({})).toBeUndefined()
  for (const url of ['http://example.com/topic', 'https://example.com', 'https://secret@example.com/topic', 'https://example.com/topic?secret']) {
    expect(() => ntfyConfig({ BANGENT_NTFY_URL: url })).toThrow('Set BANGENT_NTFY_URL to https://host/topic without credentials or query parameters.')
  }
  const store = start(false)
  const { due } = settle(store)
  expect(start().claimNotification(due)).toBeNull()
})

test('only private, unread owner results are eligible; undo does not resurrect a notification', () => {
  const store = start()
  settle(store, 'other')
  const seen = settle(store)
  seen.owner.acknowledgeResult(seen.id, seen.resultId)
  const shared = settle(store)
  shared.owner.setShared(shared.id, true)
  shared.owner.setShared(shared.id, false)
  const archived = settle(store)
  archived.owner.setArchived(archived.id, true)
  archived.owner.setArchived(archived.id, false)
  const deleted = settle(store)
  deleted.owner.markDeleted(deleted.id)
  deleted.owner.restore(deleted.id)
  const next = settle(store)
  store.markRun(next.id, true)
  expect(store.claimNotification(next.due)).toBeNull()
})

test('delivery observes a grace period and retry lease across restart; no chat data leaves the agent', async () => {
  const first = start()
  const { id, due, resultId } = settle(first)
  expect(first.claimNotification(due - 1)).toBeNull()
  const requests: Array<Request> = []
  const send = async (url: URL, init: RequestInit) => {
    requests.push(new Request(url, init))
    return new Response(null, { status: requests.length === 1 ? 503 : 200 })
  }
  await sendNextNotification(first, config, due, send)
  first.close()
  const store = start()
  await sendNextNotification(store, config, due + 59_999, send)
  expect(requests).toHaveLength(1)
  await sendNextNotification(store, config, due + 60_000, send)
  await sendNextNotification(store, config, due + 120_000, send)
  expect(requests).toHaveLength(2)
  expect(requests[0].redirect).toBe('error')
  expect(requests[0].headers.get('authorization')).toBe('Bearer test-token')
  expect(await requests[0].text()).toBe('有新回复 · New reply')
  expect(store.forOwner('owner').get(id)?.result?.id).toBe(resultId)
})

test('older deliveries cannot consume a newer failure, permanent failures and expired results do not retry', async () => {
  const store = start()
  const { id, due, owner } = settle(store)
  await sendNextNotification(store, config, due, async () => {
    store.markRun(id, true)
    store.markRun(id, false, { id: crypto.randomUUID(), outcome: 'error' })
    return new Response()
  })
  const later = owner.get(id)!.updatedAt + 15_000
  let body: unknown
  await sendNextNotification(store, config, later, async (_, init) => {
    body = init.body
    return new Response(null, { status: 401 })
  })
  expect(body).toBe('任务失败 · Run failed')
  expect(store.claimNotification(later + 60_000)).toBeNull()
  const expired = settle(store)
  expect(store.claimNotification(expired.due + 600_000)).toBeNull()
})
