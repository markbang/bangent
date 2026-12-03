import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { applyRecord, createSessionView } from '../src';
import type { AgentMessage, SessionRecord, SessionView, UiRequest } from '../src';

const captures = join(import.meta.dir, '../../../docs/spikes/pi-rpc')

/** The records Pi 1.6.1 wrote on stdout in a captured run, responses left out as the server leaves them out. */
function piRecords(file: string): Array<SessionRecord> {
  return readFileSync(join(captures, file), 'utf8')
    .split('\n')
    .flatMap((line) => {
      if (!line.trim()) {return []}
      // This checked-in capture is a fixture of Pi's wire format, not untrusted input.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const entry = JSON.parse(line) as { dir: string; raw: SessionRecord | { type: 'response' } }
      return entry.dir === 'out' && entry.raw.type !== 'response' ? [entry.raw] : []
    })
}

const fold = (records: Array<SessionRecord>, view = createSessionView()) => records.reduce(applyRecord, view)

const textOf = (message: AgentMessage | null | undefined) =>
  message && message.role === 'assistant' ? message.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('') : ''

describe('a captured Pi run folds into the conversation Pi kept', () => {
  for (const file of ['stream.jsonl', 'write.jsonl', 'abort.jsonl']) {
    test(file, () => {
      const records = piRecords(file)
      const view = fold(records)
      const ended = records.flatMap((record) => (record.type === 'message_end' ? [record.message] : []))
      expect(view.messages).toEqual(ended)
      expect(view.running).toBe(false)
      expect(view.streaming).toBeNull()
      expect(Object.values(view.tools).filter((run) => run.running)).toEqual([])
    })
  }

  test('the deltas of a streaming reply add up to the text Pi ends it with', () => {    const records = piRecords('stream.jsonl')
    let view = createSessionView()
    let compared = 0
    for (const record of records) {
      if (record.type === 'message_end' && record.message.role === 'assistant') {
        expect(textOf(view.streaming)).toBe(textOf(record.message))
        compared++
      }
      view = applyRecord(view, record)
    }
    expect(compared).toBeGreaterThan(0)
  })

  test('a view taken mid-run and folded on gives the same view as one folded from the start', () => {
    const records = piRecords('stream.jsonl')
    const whole = fold(records)
    for (let cut = 0; cut <= records.length; cut++) {
      const snapshot = structuredClone(fold(records.slice(0, cut)))
      expect(fold(records.slice(cut), snapshot)).toEqual(whole)
    }
  })

  test('a tool call shows its arguments while they stream and its result once it ran', () => {
    const records = piRecords('stream.jsonl')
    const start = records.findIndex((record) => record.type === 'tool_execution_start')
    expect(start).toBeGreaterThan(-1)
    const running = fold(records.slice(0, start + 1))
    const run = Object.values(running.tools)[0]
    expect(run.running).toBe(true)
    const end = records.findIndex((record) => record.type === 'tool_execution_end')
    const done = fold(records.slice(0, end + 1)).tools[run.toolCallId]
    expect(done.running).toBe(false)
    expect(done.result?.content.length).toBeGreaterThan(0)
  })
})

describe('waiting for the first reply', () => {
  const accepted = { type: 'bangent_prompt_taken', requestId: 'prompt-1', started: true } as const
  const start = { type: 'agent_start' } as const
  const settled = { type: 'agent_settled', aborted: false } as const
  const assistant = { role: 'assistant', content: [], stopReason: 'pending', timestamp: 1 } as const

  test('a started receipt bridges the gap before Pi starts but other receipts do not', () => {
    expect(fold([{ type: 'bangent_prompt_taken', requestId: 'other' }]).awaitingResponse).toBe(false)
    const acknowledged = fold([accepted])
    expect(acknowledged.running).toBe(false)
    expect(acknowledged.awaitingResponse).toBe(true)
    expect(fold([start], acknowledged).awaitingResponse).toBe(true)
  })

  test('blank deltas and old messages do not count; the first text clears the wait until the next run', () => {
    const waiting = fold([
      start,
      { type: 'message_update', assistantMessageEvent: { type: 'text_start', contentIndex: 0 } },
      { type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: ' \n' } },
    ], createSessionView({ messages: [{ ...assistant, content: [{ type: 'text', text: 'previous reply' }] }] }))
    expect(waiting.awaitingResponse).toBe(true)
    const answering = fold([{ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'hello' } }], waiting)
    expect(answering.awaitingResponse).toBe(false)
    expect(fold([{ type: 'message_end', message: { ...assistant, content: [{ type: 'text', text: 'hello' }] } }, start], answering).awaitingResponse).toBe(false)
    expect(fold([settled, start], answering).awaitingResponse).toBe(true)
  })

  const firstOutput: Array<SessionRecord> = [
    { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', contentIndex: 0, delta: 'thinking' } },
    { type: 'message_update', assistantMessageEvent: { type: 'toolcall_start', contentIndex: 0, id: 'tool-1', toolName: 'read' } },
    { type: 'message_end', message: { ...assistant, content: [], stopReason: 'error', errorMessage: 'Unavailable' } },
    { type: 'agent_settled', aborted: true },
    { type: 'bangent_host', status: 'exited' },
  ]
  for (const record of firstOutput) {
    const name = record.type === 'message_update' ? record.assistantMessageEvent.type : record.type
    test(`${name} clears the wait even without reply text`, () => {
      expect(fold([accepted, start, record]).awaitingResponse).toBe(false)
    })
  }
})

test('server-measured run durations are kept by assistant message timestamp', () => {
  const view = fold([
    { type: 'bangent_turn', timestamp: 1000, durationMs: 2500 },
    { type: 'bangent_turn', timestamp: 2000, durationMs: 750 },
  ])
  expect(view.turns).toEqual([
    { timestamp: 1000, durationMs: 2500 },
    { timestamp: 2000, durationMs: 750 },
  ])
})

type WithoutEnvelope<T> = T extends UiRequest ? Omit<T, 'type' | 'id'> : never
const ui = (record: WithoutEnvelope<UiRequest>): UiRequest => ({ type: 'extension_ui_request', id: `ui-${Math.random()}`, ...record })

describe('extension UI', () => {
  test('a dialog waits until bangent says it was answered', () => {
    const ask = ui({ method: 'select', title: 'Allow?', options: ['Yes', 'No'] })
    let view = applyRecord(createSessionView(), ask)
    expect(view.dialogs.map((dialog) => dialog.title)).toEqual(['Allow?'])
    view = applyRecord(view, ask)
    expect(view.dialogs).toHaveLength(1)
    view = applyRecord(view, { type: 'bangent_ui_closed', id: ask.id })
    expect(view.dialogs).toEqual([])
  })

  test('statuses and widgets are set and cleared by key; notices keep the last three', () => {
    let view: SessionView = createSessionView()
    view = applyRecord(view, ui({ method: 'setStatus', statusKey: 'a', statusText: 'Turn 1' }))
    view = applyRecord(view, ui({ method: 'setWidget', widgetKey: 'w', widgetLines: ['one', 'two'] }))
    expect(view.statuses).toEqual({ a: 'Turn 1' })
    expect(view.widgets).toEqual({ w: { lines: ['one', 'two'], placement: 'aboveEditor' } })
    view = applyRecord(view, ui({ method: 'setStatus', statusKey: 'a' }))
    view = applyRecord(view, ui({ method: 'setWidget', widgetKey: 'w' }))
    expect(view.statuses).toEqual({})
    expect(view.widgets).toEqual({})
    for (const message of ['1', '2', '3', '4']) {view = applyRecord(view, ui({ method: 'notify', message }))}
    expect(view.notices.map((notice) => notice.message)).toEqual(['2', '3', '4'])
  })

  test('a `!` command collects its output until bangent says it is done', () => {
    let view = applyRecord(createSessionView(), { type: 'bangent_bash', id: 'b1', command: 'ls', done: false })
    view = applyRecord(view, { type: 'bash_execution_update', id: 'b1', delta: 'a\n' })
    view = applyRecord(view, { type: 'bash_execution_update', id: 'b1', delta: 'b\n' })
    expect(view.bash).toEqual({ id: 'b1', command: 'ls', output: 'a\nb\n' })
    view = applyRecord(view, { type: 'bangent_bash', id: 'b1', command: 'ls', done: true })
    expect(view.bash).toBeNull()
  })
})
