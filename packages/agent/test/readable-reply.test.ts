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

test('replacing a prefilled Pi slot starts at its original boundary, not inside its own program', () => {
  const first = `${answer}\n\n\`\`\`openui-live`
  for (const initial of [[first], []]) {
    const projector = new ReplyStream()
    let reader = createSessionView()
    const send = (record: SessionRecord) => {
      reader = applyRecord(reader, readableRecord({ record, ...projector.capture(record) }, notice))
      return text(reader.streaming)?.trimEnd()
    }
    send({ type: 'bangent_messages', messages: [user] })
    expect(send({ type: 'message_start', message: message('stop', ...initial) })).toBe(initial.length ? answer : '')
    for (const chunk of [first, `${answer}\n\n\`\`\`js`]) {
      send({ type: 'message_update', assistantMessageEvent: { type: 'text_start', contentIndex: 0 } })
      const expected = chunk === first ? answer : chunk
      expect(send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: chunk } })).toBe(expected)
      expect(send({ type: 'message_update', assistantMessageEvent: { type: 'text_end', contentIndex: 0, content: chunk } })).toBe(expected)
    }
  }
})

test('rejoining a tentative fence restores ordinary Markdown once, even across text slots', () => {
  for (const language of ['js', 'openui-livX']) {
    const block = `Total\n\n\`\`\`${language}\nconst x = "\`\`\`";\n\`\`\`\n`
    const markdown = `${block}\nNext line.`
    for (const slots of [[markdown], [markdown.slice(0, 9), '', markdown.slice(9)], markdown.split(''), [block.slice(0, -1), '\n\nNext line.']]) {
      const projector = new ReplyStream()
      let raw = createSessionView({ messages: [user] })
      let reader = raw
      const send = (record: SessionRecord) => {
        const event = readableRecord({ record, ...projector.capture(record) }, notice)
        const resumed = applyRecord({ ...raw, streaming: readableStreaming(raw) }, event)
        raw = applyRecord(raw, record)
        reader = applyRecord(reader, event)
        expect(text(resumed.streaming)).toBe(text(reader.streaming))
        expect(text(readableStreaming(raw))).toBe(text(reader.streaming))
      }
      send({ type: 'bangent_messages', messages: [user] })
      send({ type: 'message_start', message: message('pending') })
      for (const [contentIndex, content] of slots.entries()) {
        send({ type: 'message_update', assistantMessageEvent: { type: 'text_start', contentIndex } })
        for (const delta of content) {
          send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex, delta } })
        }
        send({ type: 'message_update', assistantMessageEvent: { type: 'text_end', contentIndex, content } })
      }
      expect(text(reader.streaming)).toBe(markdown)
      const saved = message('stop', ...slots)
      send({ type: 'message_end', message: saved })
      expect(reader.messages.at(-1)).toEqual(saved)
    }
    const trailing = message('stop', ...block.split(''))
    expect(readableReply(trailing, notice)).toEqual(trailing)
  }
})

test('only empty settled interactive answers need a notice, not tool steps, errors or Stop', () => {
  for (const slots of [[], [''], [' \n ', '\t']]) {
    for (const reason of ['stop', 'length', 'aborted', 'error', 'toolUse', 'pending'] as const) {
      const reply = message(reason, ...slots)
      const expected = reason === 'stop' || reason === 'length' ? notice : slots.join('')
      expect(text(readableReply(reply, notice))).toBe(expected)
      expect(JSON.stringify(readableReply(reply, undefined, true))).not.toContain(notice)
    }
  }
  const tool = message('stop')
  tool.content.push({ type: 'toolCall', name: 'read', id: '1', arguments: {} })
  expect(readableReply(tool, notice)).toEqual(tool)
  const ordinary = { ...user, content: 'Hello' }
  expect(compactPage([ordinary, message('stop')], 1, 2, notice)).toEqual([message('stop')])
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
  const older = summaryPage(messages, 2, () => notice)
  const later = summaryPageAfter(messages, 1, () => notice)
  expect(older.start).toBe(1)
  expect(later.end).toBe(2)
  expect(later.messages).toEqual(older.messages)
  expect(later.messages[0]).toMatchObject({ content: [{ text: '中文 ', contentIndex: 0 }, { type: 'traceSummary', contentIndex: 1 }, { text: answer, contentIndex: 2 }] })
  expect(compactPage(messages, 1, 2)[0]).toMatchObject({ ...large, interactiveReply: true })
})
