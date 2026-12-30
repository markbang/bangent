import { expect, test } from 'bun:test'
import { isCodeIntent, readTask } from './browser-actions'
import { userDigest, verifyFacts } from './proof'
import { checkSource, wantsSource } from './source'

const rich = `root = Col([bell, badge])
$active = true
bell = Checkbox($active, "响铃")
badge = Badge($active ? "开" : "关")`
const scalar = `root = Col([flag])
$alert = false
flag = Checkbox($alert, "提醒")`
const intro = '勾选后会打开提醒。'
const block = (text: string, language = '') => ({ language, text, copyable: true, visible: true })
const reading = { prose: 8, widgets: 0, blocks: [block(rich)] }
const reply = (blocks: typeof reading.blocks) => [intro, ...blocks.map(b => b.text)].join('\n')
const check = (blocks: typeof reading.blocks, copied = blocks.map(b => b.text)) =>
  checkSource(reply(blocks), { ...reading, blocks }, async (index, text) => copied[index] === text)

test('only a request for OpenUI code needs this proof, not facts, translation or ordinary code', () => {
  expect(wantsSource('code', '给一段 OpenUI 源码。')).toBe(true)
  expect(wantsSource('code', 'Example in open-ui, please.')).toBe(true)
  expect(wantsSource('text', 'What is OpenUI?')).toBe(false)
  expect(wantsSource('text', '翻译这句：I use OpenUI.')).toBe(false)
  expect(wantsSource('code', '给一个数组遍历的例子。')).toBe(false)
})

const natural = { intent: 'openui-code', prompt: '我想自己改个提醒开关。\n只贴能复制的源码，再说说怎么用。' } as const

test('the external code evaluation intent is independent of the exact user text and accepts no extra instructions', () => {
  const task = readTask(JSON.stringify(natural))
  expect(task).toEqual(natural)
  expect(isCodeIntent(task.intent)).toBe(true)
  expect(wantsSource(task.intent, task.prompt)).toBe(true)
  expect(wantsSource('code', task.prompt)).toBe(false)
  expect(userDigest([{ role: 'user', content: task.prompt }])).toBe(Bun.SHA256.hash(natural.prompt, 'hex'))
  for (const prompt of ['', '/new', '!command', ' padded', 'line\rbreak']) {
    expect(() => readTask(JSON.stringify({ ...natural, prompt }))).toThrow('task')
  }
  for (const extra of [{ followUp: '' }, { target: ['x'] }, { value: 'x' }, { section: true }, { source: false }]) {
    expect(() => readTask(JSON.stringify({ ...natural, ...extra }))).toThrow('task-keys')
  }
  expect(() => readTask(JSON.stringify({ ...natural, intent: 'code-openui' }))).toThrow('intent')
})

test('unbranded requests require the exact first copied block regardless of its claimed language', async () => {
  const attempts: Array<number> = []
  const evaluate = (blocks: typeof reading.blocks) => checkSource(reply(blocks), { ...reading, blocks }, async (index, text) => {
    attempts.push(index)
    return blocks[index].text === text
  }, natural.intent)
  expect((await evaluate([block(rich)])).compile).toBe('rich')
  expect((await evaluate([block(rich, 'js')])).index).toBe(0)
  await expect(evaluate([block('const on = true', 'js')])).rejects.toThrow('source-compile')
  await expect(evaluate([block('broken', 'js'), block(rich)])).rejects.toThrow('source-compile')
  await expect(evaluate([block(rich.slice(0, -1)), block(scalar)])).rejects.toThrow('source-compile')
  await expect(evaluate([{ ...block(scalar), copyable: false }, block(rich)])).rejects.toThrow('source-copy')
  expect(attempts).toEqual([0, 0, 0, 0, 0])
})

test('compile the first example exactly as copied, including unlabelled, rich-only and legacy programs', async () => {
  const unrelated = block('const on = true', 'js')
  for (const language of ['', 'OpenUI', 'text', 'other']) {
    const blocks = [unrelated, block(rich, language), block(scalar, 'openui')]
    const evidence = await check(blocks)
    expect(evidence).toEqual({ index: 1, offset: reply(blocks).indexOf(rich), chars: rich.length,
      sha256: Bun.SHA256.hash(rich, 'hex'), fields: 1, compile: 'rich' })
    expect(JSON.stringify(evidence)).not.toMatch(/响铃|active|root|Checkbox|打开提醒/)
  }
  expect((await check([block(scalar), block('bad', 'openui')])).compile).toBe('scalar')
})

test('do not trim, normalize, repair, merge or skip a broken first sample in favor of later success', async () => {
  const later = block(rich, 'openui')
  for (const first of [block('broken', 'OpenUI-lang'), block('...'), block('root =', 'js'), block('root = Row([])', 'text'),
    block(`\n${scalar}`), block(`${scalar}\n`), block(scalar.replaceAll('\n', '\r\n')), block(rich.slice(0, -1)),
    block(`${scalar}\n...`), block(scalar.replace('Checkbox', 'Missing')), block(`Replace("提醒", true)`)]) {
    await expect(check([first, later])).rejects.toThrow('source-compile')
  }
  const [head, ...tail] = scalar.split('\n')
  await expect(check([block(head), block(tail.join('\n')), later])).rejects.toThrow('source-compile')
  for (const blocks of [[], [block('export default true', 'js')]]) {
    await expect(check(blocks)).rejects.toThrow('source-missing')
  }
})

test('an enabled copy of the complete visible block and separate prose are required without any widget', async () => {
  const first = block(scalar), later = block(rich)
  await expect(check([{ ...first, copyable: false }, later])).rejects.toThrow('source-copy')
  await expect(check([{ ...first, visible: false }, later])).rejects.toThrow('source-display')
  await expect(check([first, later], [rich, rich])).rejects.toThrow('source-copy')
  await expect(checkSource(rich.slice(0, -1), reading, async () => true)).rejects.toThrow('source-display')
  await expect(checkSource(rich, { ...reading, prose: 0 }, async () => true)).rejects.toThrow('source-explanation')
  await expect(checkSource(reply(reading.blocks), { ...reading, widgets: 1 }, async () => true)).rejects.toThrow('unexpected-widget')
})

const counters = (n: number) => ({ catalog: 1, armed: false, failed: false, attempts: n, reserved: n, sdkCalls: n,
  fetchAttempts: n, posts: n, metas: n, completed: n })
const point = (phase: string, n: number) => ({ phase, clicks: n, prompts: n, settled: n, counts: counters(n) })

test('the supervisor rejects missing or later receipts for unbranded tasks and still accepts ordinary code', async () => {
  const source = await checkSource(reply(reading.blocks), reading, async () => true, natural.intent)
  type Receipt = { source?: typeof source }
  const verify = (intent: string, answer: Receipt, history: Receipt, visible = reply(reading.blocks)) => verifyFacts({
    ok: true, reason: 'ok', intent, clicks: 1, prompts: 1, settled: 1, toolEvents: 0, unexpected: 0, leaks: 0,
    points: [point('ready', 0), point('before-arm', 0), { ...point('answer', 1), ...answer }, { ...point('history', 1), ...history }],
    turns: [{ user: natural.prompt, reply: visible }],
  }, [Bun.SHA256.hash(natural.prompt, 'hex')], counters(1))
  const valid = { source }
  expect(() => verify(natural.intent, valid, valid)).not.toThrow()
  for (const [answer, history] of [[{}, {}], [{}, valid], [valid, {}]]) {
    expect(() => verify(natural.intent, answer, history)).toThrow('source-history')
  }
  const later = { source: { ...source, index: 1 } }
  expect(() => verify(natural.intent, later, later)).toThrow('source-order')
  expect(() => verify(natural.intent, valid, valid, reply(reading.blocks).replace('Badge', 'Wrong'))).toThrow('source-compile')
  expect(() => verify('code', {}, {}, 'const on = true')).not.toThrow()
})

test('the supervised report requires the same content-free receipt at answer and reload and recompiles visible bytes', async () => {
  const source = await check(reading.blocks)
  const user = 'OpenUI example', text = reply(reading.blocks)
  const verify = (answer: Partial<typeof source>, history: Partial<typeof source>, visible = text) => verifyFacts({
    ok: true, reason: 'ok', intent: 'code', clicks: 1, prompts: 1, settled: 1, toolEvents: 0, unexpected: 0, leaks: 0,
    points: [point('ready', 0), point('before-arm', 0), { ...point('answer', 1), source: answer }, { ...point('history', 1), source: history }],
    turns: [{ user, reply: visible }],
  }, [Bun.SHA256.hash(user, 'hex')], counters(1))
  expect(() => verify(source, source)).not.toThrow()
  expect(() => verify({}, {})).toThrow('source-range')
  expect(() => verify(source, { ...source, index: 1 })).toThrow('source-history')
  expect(() => verify(source, source, text.replace('响铃', '提醒'))).toThrow('source-proof')
  expect(() => verify(source, source, text.replace('Badge', 'Wrong'))).toThrow('source-compile')
})
