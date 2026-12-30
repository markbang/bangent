import { expect, test } from 'bun:test'
import { ApiError, createClient, createSessionView } from '@bangent/sdk'
import type { CustomMessage, FollowUp, FollowUpAction, FollowUpsAnswer } from '@bangent/sdk'
import { checkLines } from '../src/chat/check-lines'
import { formatSessionMarkdown } from '../src/chat/export-markdown'
import { followUpList, lastFollowUpActivity } from '../src/chat/follow-ups'
import type { FollowUpState } from '../src/chat/follow-ups'
import { locateHistoryHit } from '../src/chat/history-search'
import { blocksOf } from '../src/chat/transcript'
import { translator } from '../src/i18n/translate'

const watch: FollowUp = { kind: 'ci_until_green', id: 'watch', version: 'first', paused: false, repo: 'demo/project', pr: 42, expires: 86_400_000 }
const digest: FollowUp = { kind: 'digest', id: 'digest', version: 'second', paused: true, daily: '09:00', timeZone: 'Asia/Shanghai' }
const permission = () => new AbortController().signal
const current = (states: Array<FollowUpState>) => {
  const state = states.at(-1)
  if (state?.status !== 'ready') {throw new Error('Expected a verified list')}
  return state.items
}

test('one confirmed version per change, no write on back, and only the server’s current private list', async () => {
  const states: Array<FollowUpState> = []
  const writes: Array<unknown> = []
  const paths: Array<string> = []
  let items = [watch, digest]
  const { sessions } = createClient({ fetch: async (url, init) => {
    paths.push(url)
    if (init.method === 'POST') {
      writes.push(JSON.parse(String(init.body)))
      if (writes.length === 1) {items = [{ ...watch, version: 'new', paused: true }, digest]}
      else if (writes.length === 2) {items = [items[0], { ...digest, version: 'newer', paused: false }]}
      else {items = [items[0]]}
    }
    return Response.json({ items })
  } })
  const list = followUpList(sessions, 'original/chat', () => true, state => states.push(state))
  await list.refresh()
  list.review(current(states)[0], 'cancel', permission())
  list.back()
  await list.confirm()
  expect(writes).toHaveLength(0)
  list.review(current(states)[0], 'pause', permission())
  expect(states.at(-1)).toMatchObject({ status: 'review', item: watch })
  const saving = list.confirm()
  await list.confirm()
  await saving
  expect(current(states)[0]).toEqual({ ...watch, paused: true, version: 'new' })
  list.review(current(states)[1], 'resume', permission())
  await list.confirm()
  expect(current(states)[1]).toEqual({ ...digest, paused: false, version: 'newer' })
  list.review(current(states)[1], 'cancel', permission())
  await list.confirm()
  expect(current(states)).toHaveLength(1)
  expect(paths).toEqual(Array.from({ length: 4 }, () => '/api/sessions/original%2Fchat/follow-ups'))
  expect(writes).toEqual([
    { id: 'watch', version: 'first', action: 'pause' },
    { id: 'digest', version: 'second', action: 'resume' },
    { id: 'digest', version: 'newer', action: 'cancel' },
  ])
})

test('stale or locked confirmation, lost receipt and contradictory success never claim a change or replay a write', async () => {
  const states: Array<FollowUpState> = []
  const writes: Array<FollowUpAction> = []
  const list = followUpList({
    followUps: async () => ({ items: [watch] }),
    async changeFollowUp(_session, body) {
      writes.push(body)
      if (writes.length === 1) {throw new ApiError(409, 'conflict', 'private detail')}
      if (writes.length === 2) {throw new Error('disconnected')}
      return { items: [watch] }
    },
  }, 'here', () => true, state => states.push(state))
  const lock = new AbortController()
  await list.refresh()
  list.review(watch, 'pause', lock.signal)
  lock.abort()
  await list.confirm()
  expect(states.at(-1)).toEqual({ status: 'conflict' })
  expect(writes).toHaveLength(0)
  for (const status of ['conflict', 'unconfirmed', 'unconfirmed'] as const) {
    await list.refresh()
    list.review(watch, 'pause', permission())
    await list.confirm()
    await list.confirm()
    expect(states.at(-1)).toEqual({ status })
  }
  expect(writes).toHaveLength(3)
})

test('a home review stays put on the same version and never silently accepts a newer one', async () => {
  const states: Array<FollowUpState> = []
  const writes: Array<FollowUpAction> = []
  let latest = watch
  const list = followUpList({
    followUps: async () => ({ items: [latest] }),
    async changeFollowUp(_session, action) {
      writes.push(action)
      throw new ApiError(409, 'pi-refused', 'changed')
    },
  }, 'original', () => true, state => states.push(state))
  await list.refresh()
  list.review(watch, 'pause', permission())
  list.changed(watch.id, watch.version)
  expect(states.at(-1)).toMatchObject({ status: 'review' })
  latest = { ...watch, paused: true, version: 'paused' }
  list.changed(watch.id, latest.version)
  expect(states.at(-1)).toEqual({ status: 'conflict' })
  await list.confirm()
  expect(writes).toEqual([])
  await list.refresh()
  list.review(current(states)[0], 'cancel', permission())
  await list.confirm()
  list.changed(watch.id, 'resumed')
  expect(states.at(-1)).toEqual({ status: 'conflict' })
  await list.confirm()
  expect(writes).toEqual([{ id: watch.id, version: 'paused', action: 'cancel' }])
})

test('completion while resuming wins over late reads, stale reviews and a late POST response', async () => {
  const states: Array<FollowUpState> = []
  const earlier = Promise.withResolvers<FollowUpsAnswer>()
  const saving = Promise.withResolvers<FollowUpsAnswer>()
  let reads = 0
  const paused = { ...watch, paused: true }
  const list = followUpList({
    async followUps() {
      reads++
      if (reads === 1) {return earlier.promise}
      return { items: reads < 4 ? [paused] : [] }
    },
    changeFollowUp: () => saving.promise,
  }, 'here', () => true, state => states.push(state))
  const old = list.refresh()
  await list.refresh()
  earlier.resolve({ items: [watch] })
  await old
  expect(current(states)).toEqual([paused])
  list.review(paused, 'resume', permission())
  await list.refresh()
  await list.confirm()
  expect(current(states)).toEqual([paused])
  list.review(paused, 'resume', permission())
  const write = list.confirm()
  await list.refresh()
  saving.resolve({ items: [{ ...watch, version: 'late' }] })
  await write
  expect(current(states)).toEqual([])
  expect(JSON.stringify(states)).not.toContain('late')
})

test('leaving this chat or replacing the login discards buffered reads and writes', async () => {
  for (const exit of ['leave', 'replace']) {
    for (const writing of [false, true]) {
      const states: Array<FollowUpState> = []
      let signedIn = true
      const pending = Promise.withResolvers<FollowUpsAnswer>()
      const list = followUpList({
        followUps: async () => writing ? { items: [watch] } : pending.promise,
        changeFollowUp: () => pending.promise,
      }, 'here', () => signedIn, state => states.push(state))
      if (writing) {
        await list.refresh()
        list.review(watch, 'cancel', permission())
      }
      const result = writing ? list.confirm() : list.refresh()
      if (exit === 'leave') {list.close()} else {signedIn = false}
      const before = states.length
      pending.resolve({ items: writing ? [] : [watch] })
      await result
      expect(states).toHaveLength(before)
    }
  }
})

const link = 'https://github.com/demo/project/actions/runs/123/job/456'
const prefix = 'CI · demo/project#42 · aaaaaaaaaaaa · '
const notice = (content: string): CustomMessage => ({ role: 'custom', customType: 'bangent-follow-up', display: true, timestamp: 1, content })

test('only check details following a failed check in a genuine CI notice become links', () => {
  const header = `${prefix}A required check did not pass. Still watching.`
  for (const url of ['javascript:alert(1)', 'https://github.com@other.test/demo/project/runs/42', `${link}?token=hidden`, `${link}/../7`,
    'https://github.com/demo/project/pull/43/checks?check_run_id=12', 'https://github.com/demo/project/actions/new',
    link.replace('project', 'other'), link.replace('https:', 'http:'), link.replace('.com/', '.com.other.test/'), `${link} more`]) {
    expect(checkLines(notice(`${header}\n• test\n${url}`))?.some(line => line.link)).toBe(false)
  }
  const text = `${header}\n• test\n${link}`
  expect(checkLines(notice(text))?.at(-1)?.link).toBe(true)
  expect(checkLines(notice(`${header}\n${link}`))?.at(-1)?.link).toBe(false)
  expect(checkLines(notice(`Project digest · ${text}`))).toBeUndefined()
  expect(checkLines(notice(`提醒 · ${text}`))).toBeUndefined()
  expect(checkLines({ ...notice(text), customType: 'unrelated' })).toBeUndefined()
  expect(checkLines({ ...notice(text), display: false })).toBeUndefined()
  const other = createSessionView({ messages: [{ role: 'user', content: text, timestamp: 1 },
    { role: 'assistant', content: [{ type: 'text', text }], timestamp: 2, stopReason: 'stop' }] })
  expect(lastFollowUpActivity(other.messages)).toBeUndefined()
  expect(blocksOf(other).some(block => 'checks' in block)).toBe(false)
})

function digestTargets(message: CustomMessage) {
  const block = blocksOf(createSessionView({ messages: [message] }))[0]
  return block?.kind === 'note' ? block.digest : undefined
}

test('only structured private digest notices link their titles; pasted paths and headings stay inert', () => {
  const source = '12345678-9abc-4def-8012-3456789abcde'
  const delivery = '87654321-9abc-4def-8012-3456789abcde'
  const title = '[Not markdown](//other.test) <img src=x>'
  const excerpt = `• Other /s/${delivery}`
  const content = `Project digest\n${title}\n${excerpt}`
  const digest = { ...notice(content), details: { delivery, digest: [source] } }
  expect(digestTargets(digest)).toEqual([source])
  expect(digestTargets({ ...digest, content: `项目日报\n${title}\n${excerpt}` })).toEqual([source])
  expect(digestTargets(notice(content))).toBeUndefined()
  expect(digestTargets({ ...digest, display: false })).toBeUndefined()
  expect(digestTargets({ ...digest, customType: 'unrelated' })).toBeUndefined()
  expect(digestTargets({ ...digest, content: `Reminder · ${content}` })).toBeUndefined()
  expect(digestTargets({ ...digest, content: `${content}\nInjected\n/s/${delivery}` })).toBeUndefined()
  for (const invalid of [`${source}?a=b`, `../${source}`, `//example.test`, 'javascript:alert(1)', '/s/a', `${source}\n`, 42, null]) {
    expect(digestTargets({ ...digest, details: { delivery, digest: [invalid] } })).toBeUndefined()
  }
  const exported = formatSessionMarkdown({ view: createSessionView({ messages: [digest] }) })
  expect(exported).toContain('> ```text')
  expect(exported).not.toContain(source)
})

test('Chinese check names and full URLs keep their original search offsets and export safely as text', async () => {
  const text = `${prefix}有必跑检查未通过，继续跟踪。\n• 构建\n${link}\n• ![name](https://other.test/image)`
  const message = notice(text)
  const view = createSessionView({ messages: [message] })
  const block = blocksOf(view)[0]
  expect(block.kind === 'note' && block.checks?.map(line => line.text).join('\n')).toBe(text)
  const exported = formatSessionMarkdown({ view })
  expect(exported).toContain('> ```text')
  expect(exported).toContain(`> • 构建\n> ${link}`)
  const scope = { sessionId: 'original', traceEpoch: 'host', query: 'job/456' }
  const offset = text.indexOf(scope.query)
  const location = await locateHistoryHit({
    history: async () => ({ messages: [message], before: null }),
    search: async () => {throw new Error('Not expected')},
  }, scope, { field: 'note', messageIndex: 0, contentIndex: 0, matchIndex: 0, before: 'host:1', offset, length: scope.query.length }, permission())
  expect(location.highlight.range.start).toBe(offset)
  expect(blocksOf(location.view)[0]).toEqual(block)
})

test('the visible trace and export use a localized label, not the follow-up payload or its internal identifiers', () => {
  const view = createSessionView({ messages: [
    { role: 'assistant', content: [{ type: 'toolCall', id: 'call', name: 'follow_up', arguments: { id: 'private-id' } }], stopReason: 'toolUse', timestamp: 1 },
    { role: 'toolResult', toolCallId: 'call', toolName: 'follow_up', content: [{ type: 'text', text: 'private-id' }], timestamp: 2, isError: false },
  ] })
  const toolResult = view.messages[1]
  if (toolResult.role !== 'toolResult') {throw new Error('Expected the second message to be a tool result')}
  expect(lastFollowUpActivity(view.messages)).toBe(toolResult)
  expect(JSON.stringify(blocksOf(view))).not.toContain('private-id')
  expect(formatSessionMarkdown({ view, t: translator('zh') })).toContain('跟进安排')
  expect(formatSessionMarkdown({ view })).not.toContain('follow_up')
})
