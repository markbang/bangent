import { createSessionView, parseViewProgram, wantsInteractiveReply } from '@bangent/sdk'
import { createStreamingParser } from '@openuidev/lang-core'
import { expect, test } from 'bun:test'
import { budgetPrompt, budgetReply, discussionPrompt, itineraryReply } from '../e2e/openui-fixtures'
import { openUIEnvelope } from '../src/chat/openui-envelope'
import { displayValue, openUIRows } from '../src/chat/openui-program'
import { blocksOf } from '../src/chat/transcript'

const source = (text: string) => openUIEnvelope(text, false)?.program ?? ''

test('the official streaming parser accepts the same statements and signatures', () => {
  const schema = { $defs: {
    Col: { properties: { children: {} } }, Title: { properties: { text: {}, size: {} } },
    Text: { properties: { text: {} } }, Input: { properties: { value: {}, label: {}, type: {} } },
    Checkbox: { properties: { checked: {}, label: {}, lineThrough: {} } },
  } }
  for (const program of [source(budgetReply), source(itineraryReply),
    'root = Col([heading, amount, done])\n$qty = 2\n$p1 = false\nheading = Title("Supplies", "lg")\namount = Input($qty, "Quantity", "number")\ndone = Checkbox($p1, "Jacket", true)',
  ]) {
    const parsed = createStreamingParser(schema, 'Col').set(program, true)
    expect(parsed.meta).toMatchObject({ incomplete: false, errors: [], unresolved: [], orphaned: [] })
    expect(parsed.root?.typeName).toBe('Col')
    expect(parsed.root?.props.children).toHaveLength(openUIRows(program, false)?.length ?? -1)
  }
})

test('explicit intent and a completed assistant reply are both required on replay', () => {
  for (const prompt of [discussionPrompt, 'Give me Markdown', '解释可交互代码', '请不要交互式回答', 'Show interactive syntax', `Interactive: ${budgetReply}`]) {
    expect(wantsInteractiveReply(prompt)).toBe(false)
  }
  for (const stopReason of ['length', 'aborted', 'error', 'stop'] as const) {
    const blocks = blocksOf(createSessionView({ messages: [
      { role: 'user', timestamp: 1, content: budgetPrompt },
      { role: 'assistant', timestamp: 2, content: [{ type: 'text', text: budgetReply }], stopReason },
    ] }))
    const reply = blocks.find(block => block.kind === 'text')
    expect(!!reply?.program).toBe(stopReason === 'stop')
    expect(reply?.text).toBe(budgetReply.split('\n')[0])
  }
  for (const text of [budgetReply.replace('openui-live', 'openui'), '```md\n' + budgetReply + '\n```', budgetReply + '\nMore', budgetReply.slice(0, -1)]) {
    expect(source(text)).toBe('')
  }
})

test('every streaming prefix is bounded; only complete statements render and a missing close stays inert', () => {
  for (let i = 0; i < budgetReply.length; i++) {
    const text = budgetReply.slice(0, i)
    const live = openUIEnvelope(text, true)
    if (i > budgetReply.indexOf('```')) {expect(live?.answer).toBe(budgetReply.split('\n')[0])}
    if (live?.program) {
      expect(live.program.endsWith('\n')).toBe(true)
      expect(openUIRows(live.program, true)).not.toBeNull()
    }
    expect(source(text)).toBe('')
  }
  const huge = 'Answer\n\n```openui-live\n' + '('.repeat(500_000) + '\n```'
  for (const streaming of [true, false]) {
    const result = openUIEnvelope(huge, streaming)
    expect(result?.program).toBeNull()
    expect(result).toEqual({ answer: 'Answer', program: null })
  }
})

test('never truncates a readable answer or treats a malformed or incomplete envelope as source', () => {
  const answer = '长回答'.repeat(2400) + ' · 最后一句'
  for (const tail of ['`', '```openui-li', '```openui-live\nroot = Col([', '```openui-live\n' + 'x'.repeat(8193), '```openui-live\nscript\n```']) {
    expect(openUIEnvelope(`${answer}\n\n${tail}`, false)).toEqual({ answer, program: null })
  }
  expect(openUIEnvelope(budgetReply.replaceAll('\n', '\r\n'), false)?.program).toBe(source(budgetReply))
  for (const code of ['实现一个交互式命令行', 'Make the settings form editable', 'Show a checkable UI code example']) {
    expect(wantsInteractiveReply(code)).toBe(false)
  }
  for (const [suffix, lineThrough] of [['', false], [', false', false], [', true', true]] as const) {
    const program = `root = Col([x])\n$a = true\nx = Checkbox($a, "Bag"${suffix})`
    expect(openUIRows(program, false)?.[0]).toMatchObject({ kind: 'Checkbox', lineThrough })
  }
})

test('rejects recovery, cycles, unknown capabilities and unbounded evaluation before they reach the view', () => {
  for (const expression of [
    'Text("ok") // comment', 'Text("ok") # ignored', "Text('hello')", 'Text("missing)', 'Text("ok"), Text("x")',
    'HtmlView("<script>")', 'Image("https://example.test")', 'Query("get")', 'Text(@Run("x"))', 'Text(@Each(x, "a", a))',
    'Text(@ToAssistant("run"))', 'Text(@OpenUrl("file:///"))', 'Text(@Set($x, 1))', 'Text($x = 1)',
    'Text(@Round(1, 10))', 'Text(@Round(1, 1.2))', 'Text(@Round(1, $x))', 'Text(@Round(1, 2, 3))',
    'Text(1.2.3)', 'Text(1000000001)', 'Text(x)', 'Text($missing)', 'Text(x.constructor)', 'Col([x])', 'Col([root])',
    'Input(12, "cost", "number")', 'Checkbox($missing, "done")', 'Text(' + '1+'.repeat(100) + '1)',
    'Text(' + '('.repeat(15) + '1' + ')'.repeat(15) + ')', `Title("${'a'.repeat(161)}")`,
  ]) {
    for (const partial of [true, false]) {
      expect(openUIRows('root = Col([x])\nx = ' + expression, partial)).toBeNull()
    }
  }
  for (const program of ['root = Col([x, x])', 'root = Col([\nx\n])', 'root = Col([root])',
    'root = Col([x])\nx = Text("ok")\nx = Text("again")', `root = Col([${Array.from({ length: 25 }, (_, i) => `x${i}`).join(',')}])`,
    source(budgetReply).replace('Input($budget', 'Input($budget + 1'), ' '.repeat(8193),
  ]) {expect(openUIRows(program, false)).toBeNull()}
})

test('v2 text fields require a complete, bounded program with one visible label for every value', () => {
  const date = 'root = Col([due, note])\n$date = "18 日"\ndue = Input($date, "付款日", "text")\nnote = Text("届时请确认。")'
  expect(parseViewProgram(date)?.fields[0]).toMatchObject({ kind: 'Input', type: 'text', label: '付款日', initial: '18 日' })
  expect(openUIRows(date, false)).toBeNull()
  const message = { role: 'assistant', interactiveReply: false, timestamp: 1, content: [{ type: 'text', text: '付款日 18 日。' }],
    bangentView: { version: 2, program: date } } as const
  for (const stopReason of ['stop', 'aborted', 'error', 'length'] as const) {
    const view = createSessionView({ messages: [{ ...message, content: [...message.content, { type: 'text', text: '' }], stopReason }] })
    const block = blocksOf(view).find(block => block.kind === 'text')
    expect(block?.text).toBe('付款日 18 日。')
    expect(block?.viewProgram).toBe(stopReason === 'stop' ? date : undefined)
  }
  for (const invalid of [date.replace('18 日', ''), date.replace('18 日', 'a'.repeat(161)), date.replace('付款日', ' '),
    date.replace('18 日', 'https://example.test'), date.replace('"text"', '"number"'), `${date}\n$hidden = "extra"`,
    date.replace('Text("届时请确认。")', 'Input($date, "Another", "text")'),
  ]) {expect(parseViewProgram(invalid)).toBeNull()}
  for (const supported of [date.replace('Text("届时请确认。")', 'Text("x" + "y")'), source(budgetReply), source(itineraryReply)]) {
    expect(parseViewProgram(supported)).not.toBeNull()
  }
})

test('explicit new Markdown wins over legacy user intent even during streaming and on a one-message page', () => {
  const user = { role: 'user', content: budgetPrompt, timestamp: 1 } as const
  const example = { role: 'assistant' as const, interactiveReply: false, stopReason: 'stop' as const,
    content: [{ type: 'text' as const, text: budgetReply }], timestamp: 2 }
  const split = { ...example, content: [budgetReply.slice(0, -10), budgetReply.slice(-10)].map(text => ({ type: 'text' as const, text })) }
  for (const view of [createSessionView({ messages: [user, example] }), createSessionView({ messages: [example] }),
    createSessionView({ messages: [user, split] }), { ...createSessionView({ messages: [user] }), streaming: example }]) {
    const block = blocksOf(view).find(block => block.kind === 'text')
    expect(block?.text).toBe(budgetReply)
    expect(block?.program).toBeUndefined()
    expect(block?.viewProgram).toBeUndefined()
  }
})

test('local numbers follow OpenUI arithmetic; empty inputs, zero and overflow never produce invalid output', () => {
  const rows = openUIRows(source(budgetReply), false)
  const output = (budget: number | null, people: number | null) => {
    const numbers = new Map([['$budget', budget], ['$people', people]])
    return rows?.flatMap(row => row.kind === 'Text' ? [displayValue(row.value, numbers)] : [])
  }
  expect(output(6000, 2)).toEqual(['住宿 · ¥2400', '交通与餐饮 · ¥3600', '人均 · ¥3000'])
  expect(output(9000, 2)).toEqual(['住宿 · ¥3600', '交通与餐饮 · ¥5400', '人均 · ¥4500'])
  expect(output(9000, 7)?.at(-1)).toBe('人均 · ¥1285.71')
  expect(output(null, 4)).toEqual(['住宿 · ¥0', '交通与餐饮 · ¥0', '人均 · ¥0'])
  expect(output(9000, null)?.at(-1)).toBe('人均 · ¥0')
  expect(output(9000, 0)?.at(-1)).toBe('人均 · ¥0')
  expect(output(9000, 1e-310)?.at(-1)).toBe('—')
})
