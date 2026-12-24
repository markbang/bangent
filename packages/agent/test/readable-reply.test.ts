import { expect, test } from 'bun:test'
import { applyRecord, createSessionView } from '@bangent/protocol'
import type { AgentMessage, AssistantMessage, SessionRecord } from '@bangent/protocol'
import { readableRecord, readableReply, readableStreaming, ReplyStream } from '../src/sessions/readable-reply'
import { compactPage, pageEnd, pageStart, summaryPage, summaryPageAfter } from '../src/sessions/transcript-page'

const user: AgentMessage = { role: 'user', content: 'Show an editable budget.', timestamp: 1 }
const message = (stopReason: AssistantMessage['stopReason'], ...slots: Array<string>): AssistantMessage => ({
  role: 'assistant', stopReason, timestamp: 2, content: slots.map(text => ({ type: 'text', text })),
})
const answer = '调整结果：20'
const source = '```OpenUI-Live\nroot = BAD()\n```'
const notice = 'Unavailable'
const text = (m: AssistantMessage | null) => m?.content.map(p => p.type === 'text' ? p.text : '').join('')

function stream(...slots: Array<string>) {
  const stream = new ReplyStream()
  let view = createSessionView()
  const seen: Array<SessionRecord> = []
  function send(record: SessionRecord) {
    const frame = { record, ...stream.capture(record) }
    view = applyRecord(view, record)
    seen.push(readableRecord(frame, notice))
    return readableStreaming(view)
  }
  send({ type: 'bangent_messages', messages: [user] })
  send({ type: 'agent_start' })
  send({ type: 'message_start', message: message('pending') })
  const snapshots: Array<string | undefined> = []
  for (const [contentIndex, content] of slots.entries()) {
    send({ type: 'message_update', assistantMessageEvent: { type: 'text_start', contentIndex } })
    for (const delta of content) {
      const mid = send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex, delta } })
      snapshots.push(text(mid))
    }
    send({ type: 'message_update', assistantMessageEvent: { type: 'text_end', contentIndex, content } })
  }
  const saved = message('aborted', ...slots)
  send({ type: 'message_end', message: saved })
  send({ type: 'turn_end', message: saved, toolResults: [] })
  send({ type: 'agent_end', messages: [saved], willRetry: false })
  const deltas = seen.flatMap(record => record.type === 'message_update' && record.assistantMessageEvent.type === 'text_delta' ? [record.assistantMessageEvent.delta] : [])
  return { seen, snapshots, deltas }
}

test('every split including empty slots, single character deltas and a fresh indented slot stays readable before Stop', () => {
  for (let i = 0; i <= source.length; i++) {
    for (const slots of [[`${answer}\r\n\t${source.slice(0, i)}`, '', source.slice(i)], [answer, `  ${source.slice(0, i)}`, ...source.slice(i).split('')]]) {
      const { seen, snapshots, deltas } = stream(...slots)
      expect(deltas.join('').trim()).toBe(answer)
      expect(deltas[0]).toBe(answer[0])
      expect(JSON.stringify(seen)).not.toMatch(/`|OpenUI|BAD|root|Unavailable/)
      expect(snapshots.every(s => s !== undefined && answer.startsWith(s.trimEnd()))).toBe(true)
      expect(text(readableReply(message('stop', ...slots), notice))).toBe(answer)
    }
  }
})

test('a tentative marker does not suppress other Markdown, and only final program-only answers need a notice', () => {
  for (const language of ['js', 'openui-livX', '', 'openui']) {
    const body = `${answer}\n\n\`\`\`${language}\nconst x = 1;\n\`\`\``
    expect(stream(`${body}\n`).deltas.join('')).toBe(`${body}\n`)
    expect(text(readableReply(message('stop', ...body.split('')), notice))).toBe(body)
  }
  const body = '```js\nconst n = 20;\n```'
  for (const ticks of ['`', '``', '```']) {
    expect(text(readableReply(message('aborted', body, `\n\n${ticks}`), notice))).toBe(body)
    const view = createSessionView({ messages: [user] })
    view.streaming = message('stop', body, `\n\n${ticks}`)
    expect(text(readableStreaming(view))).toBe(body)
  }
  for (const reason of ['aborted', 'error', 'toolUse', 'pending', 'stop', 'length'] as const) {
    for (let end = 1; end <= source.length; end++) {
      const reply = message(reason, ...source.slice(0, end).split(''))
      expect(text(readableReply(reply, notice))).toBe(reason === 'stop' || reason === 'length' ? notice : '')
    }
  }
})

test('a page keeps its original byte boundary and text slots even when its prompt is outside the page', () => {
  const large = message('stop', '中文 ', `${answer}\n\n\``, `\`\`openui-live\n${'x'.repeat(70_000)}`)
  large.content.splice(1, 0, { type: 'thinking', thinking: 'trace' })
  const messages = [user, large, { ...user, timestamp: 3 }]
  expect(pageStart(messages, 2, undefined, true)).toBe(1)
  expect(pageEnd(messages, 1, undefined, true)).toBe(2)
  const compact = compactPage(messages, 1, 2, notice)
  expect(compact[0]).toMatchObject({ content: [{ text: '中文 ' }, { thinking: 'trace' }, { text: answer }, { text: '' }] })
  const older = summaryPage(messages, 2, notice)
  const later = summaryPageAfter(messages, 1, notice)
  expect(older.start).toBe(1)
  expect(later.end).toBe(2)
  expect(later.messages).toEqual(older.messages)
  expect(later.messages[0]).toMatchObject({ content: [{ text: '中文 ', contentIndex: 0 }, { type: 'traceSummary', contentIndex: 1 }, { text: answer, contentIndex: 2 }] })
  expect(compactPage(messages, 1, 2)[0]).toMatchObject({ ...large, interactiveReply: true })
})
