import { afterEach, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readTask, samplePlan } from './browser-actions'
import { projectionOf } from './browser-events'
import { verifyMaterial } from './browser-frames'
import { replyProbe } from './outcome'
import { gateway, reserve } from './gateway'
import type { Factory } from './gateway'
import { origin, prepare, supervise } from './isolated'
import { preflight } from './run'
import { collect, frameList, userDigest, verifyFacts } from './proof'
import { openCase, spent } from './supervisor'
import { forward, inputOf, model, path, provider, route } from './text'
import type { Message } from './text'

const roots: Array<string> = []
function temporary() {
  const dir = mkdtempSync('/tmp/bangent-offline-')
  roots.push(dir)
  return dir
}
afterEach(() => {
  for (const root of roots.splice(0)) {rmSync(root, { force: true, recursive: true })}
})

const messages: Array<Message> = [
  { role: 'system', content: '  a\n' }, { role: 'user', content: [{ type: 'text', text: 'b' }, { type: 'text', text: ' c' }] },
  { role: 'assistant', content: 'd\n' }, { role: 'system', content: 'e' }, { role: 'user', content: 'f ' },
]
const request = { model, stream: true, stream_options: { include_usage: true }, store: false, max_completion_tokens: 1234,
  tools: [{ type: 'function', function: { name: 'unused' } }], messages }

test('no role, block, history or whitespace changes; tool declarations are counted, never copied', () => {
  expect(inputOf(request)).toEqual({ tools: 1, input: { provider, model, messages } })
  for (const extra of [{ role: 'tool', content: 'x' }, { role: 'assistant', content: 'x', tool_calls: [] },
    { role: 'developer', content: 'x' }, { role: 'user', content: [{ type: 'image' }] },
    { role: 'user', content: [{ type: 'text', text: 'x', hidden: 'y' }] }]) {
    expect(() => inputOf({ ...request, messages: [extra, ...messages] })).toThrow('request-messages')
  }
  for (const edit of [{ stream: false }, { model: 'other' }, { tool_choice: 'required' }, { functions: [] }, { n: 2 }]) {
    expect(() => inputOf({ ...request, ...edit })).toThrow()
  }
})

const meta = { type: 'meta', completionId: 'test/id 1', model, provider, systemPromptPath: null }
const delta = { type: 'delta', text: 'x' }
const message = { role: 'assistant', stopReason: 'stop', content: [
  { type: 'thinking', thinking: 'private' }, { type: 'text', text: 'x' }, { type: 'text', text: 'x' },
] }
const done = { type: 'done', completionId: meta.completionId, message, usage: null }
const result = { completionId: meta.completionId, provider, model, systemPromptPath: null, message, usage: null }
async function* events(sequence: Array<unknown>, end: unknown = result) {
  yield* sequence
  return end
}

test('no terminator on truncation, drift, missing meta/done, replay, fallback, mismatched return or abort', async () => {
  const good = [meta, delta, delta, done]
  for (const stream of [events([done]), events([meta, done]), events([meta, meta]), events([delta]), events([meta, delta, done]),
    events([{ ...meta, model: 'other' }]), events([{ ...meta, systemPromptPath: 'file' }]), events([meta, delta, delta]),
    events([...good, delta]), events(good, { ...result, completionId: 'other' }), events(good, { ...result, provider: 'other' }),
    events(good, { ...result, message: { ...message, content: [{ type: 'text', text: 'xy' }] } }),
    events(good, { ...result, contextFallbacks: [{}] }), events(good, { ...result, message: { ...message, stopReason: 'length' } }),
    events(good, { ...result, message: { ...message, content: [...message.content, { type: 'tool_use' }] } })]) {
    const lines: Array<string> = []
    await expect(forward(stream, new AbortController().signal, new Set(), () => {}, line => lines.push(line))).rejects.toThrow()
    expect(lines.join('')).not.toContain('[DONE]')
  }
  await expect(forward(events(good), AbortSignal.abort(), new Set(), () => {}, () => {})).rejects.toThrow()
  await expect(forward(events(good), new AbortController().signal, new Set([meta.completionId]), () => {}, () => {})).rejects.toThrow('meta')
})

const open = `⟪${crypto.randomUUID()}:view⟫`, stale = `⟪${crypto.randomUUID()}:view⟫`, close = '⟪/view⟫'
const system = (line: string): Message => ({ role: 'system', content: [{ type: 'text', text: `private-guide\n${line}\n<program>\n${close}\n` }] })
const probe = replyProbe([system(open), { role: 'assistant', content: stale }, { role: 'user', content: stale }])
const wrap = (source: string) => `private-body\n${open}\n${source}\n${close}`
const rich = `root = Col([box])
$privateValue = 2
box = Card([knob, plot, sheet])
knob = Slider($privateValue, "private-label", 1, 5, 1)
plot = Chart("bar", "private-title", [["private-row", $privateValue]])
sheet = Table(["private-header"], [[$privateValue]])`

test('only a unique current system marker distinguishes missing, wrong and malformed text envelopes', () => {
  const unknown = { envelope: 'unknown', compile: 'unknown' } as const
  expect(probe('plain Markdown')).toEqual({ ...unknown, envelope: 'absent' })
  for (const input of [[], [system(open), system(stale)], [{ role: 'user' as const, content: system(open).content }]]) {
    expect(replyProbe(input)(wrap(rich))).toEqual(unknown)
  }
  expect(probe(rich)).toEqual(unknown)
  for (const text of [wrap(rich).replace(open, stale), wrap(rich).replace(close, ''), wrap(rich) + close]) {
    expect(probe(text)).toEqual({ ...unknown, envelope: 'delimiter-mismatch' })
  }
  for (const text of [wrap(rich).replace('\n', ''), wrap(rich).replace(open, `${open} `), wrap(rich) + 'tail', wrap(rich).replace('private-body', '')]) {
    expect(probe(text)).toEqual({ ...unknown, envelope: 'line-mismatch' })
  }
  expect(probe(wrap('Replace("private-label", 3)'))).toEqual({ ...unknown, envelope: 'lines' })
  expect(probe(wrap(`\n${rich}`))).toEqual({ envelope: 'lines', compile: 'rejected' })
  expect(probe(wrap('root = Col([a])\n$x = []\na = Collection($x, "private-label")'))).toEqual({
    envelope: 'lines', compile: 'collections', fields: 1, Col: 1, Collection: 1,
  })
})

test('only a verified return is measured; stream bytes and original digest stay independent of content-free facts', async () => {
  const text = `${wrap(rich).replaceAll('\n', '\r\n')}  \n`
  const final = { ...message, content: [message.content[0], { type: 'text', text }] }
  const sequence = [meta, { type: 'thinking_delta', text: stale }, { ...delta, text }, { ...done, message: final }]
  const lines: Array<string> = [], log: Array<unknown> = []
  const signal = new AbortController().signal
  const summary = await forward(events(sequence, { ...result, message: final }), signal, new Set(),
    (name, details) => log.push({ name, ...details }), line => lines.push(line), probe)
  expect(lines[0]).toContain(JSON.stringify(text))
  expect(lines.at(-1)).toBe('data: [DONE]\n\n')
  expect(log.at(-1)).toEqual({ name: 'matched', deltas: 1, chars: text.length, sha256: Bun.SHA256.hash(text, 'hex') })
  expect(summary).toEqual({ envelope: 'lines', compile: 'rich', fields: 1, Col: 1, Card: 1, Slider: 1, Chart: 1, Table: 1 })
  expect(JSON.stringify([log, summary])).not.toMatch(/private|⟪|⟫|root =|test\/id/)
  let inspected = false
  await expect(forward(events(sequence), signal, new Set(), () => {}, () => {}, raw => {
    inspected = true
    return probe(raw)
  })).rejects.toThrow('delta-mismatch')
  expect(inspected).toBe(false)
})

test('assistant projection is independent of compilation and does not imply a visible widget', () => {
  const bangentView = { version: 2, program: rich, id: 'private-id' }
  expect(projectionOf({ bangentView })).toBe('view-v2')
  expect(projectionOf({ interactiveUnavailable: true })).toBe('unavailable')
  for (const value of [{}, { bangentView: {} }, { bangentView, interactiveUnavailable: true }]) {
    expect(projectionOf(value)).toBe('unknown')
  }
})

const space = crypto.randomUUID()
const keys = { control: 'driver', pi: 'local' }
const platform = { provider, id: model, model: { credential: 'platform', cost: { input: 8, output: 40 } } }
const ports = { web: 3100, agent: 3102, bridge: 3104 }
const base = origin(ports.bridge)
function fixture({ entries = [platform], retry = false, budget = temporary(), pause }: {
  entries?: Array<{ provider: string; id: string; model?: { credential: string }; credential?: string }>
  retry?: boolean
  budget?: string
  pause?: Promise<void>
} = {}) {
  const log: Array<Record<string, string | number | boolean>> = []
  const observed = { calls: 0, posts: 0 }
  const create: Factory = ({ fetch: send, baseUrl }) => ({
    models: { async list({ spaceId }) {
      await send(`${baseUrl}/api/models?spaceId=${spaceId}`, {})
      return { test: entries }
    } },
    space: id => ({ streamCompletion(input, { signal }) {
      observed.calls++
      expect(existsSync(join(budget, `${observed.calls}.json`))).toBe(true)
      expect(log.at(-1)?.event).toBe('reserved')
      const completionId = `${meta.completionId}/${observed.calls}`
      const post = () => send(`${baseUrl}/api/spaces/${id}/completions`, {
        method: 'POST', headers: new Headers({ Accept: 'text/event-stream', 'Content-Type': 'application/json' }),
        body: JSON.stringify({ ...input, stream: true }), signal,
      })
      return (async function* () {
        await post()
        if (retry) {await post()}
        yield { ...meta, completionId }
        yield { type: 'thinking_delta', text: 'private' }
        yield delta
        if (pause) {await pause}
        yield delta
        yield { type: 'usage', usage: {} }
        yield { ...done, completionId }
        return { ...result, completionId }
      })()
    } }),
  })
  const gate = gateway(create, { spaceId: space, target: space }, keys, budget, { record: event => log.push(event), inspect: copy => copy.reverse() }, (_, init) => {
    if (init.method === 'POST') {
      observed.posts++
      expect(init.body).toBe(JSON.stringify({ provider, model, messages, stream: true }))
      expect(init.redirect).toBe('error')
    }
    return Promise.resolve(new Response(null, { headers: { 'content-type': 'text/event-stream' } }))
  })
  const command = (action: string, key = keys.control) => gate.control(new Request(`http://localhost/${action}`, {
    method: 'POST', headers: { authorization: `Bearer ${key}` },
  }))
  const call = (key = keys.pi, extra = {}) => gate.handle(new Request(`${base}${path}`, {
    method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ ...request, ...extra }),
  }), base)
  return { gate, log, observed, command, call, budget }
}

test('exact Space and platform credential on the same entry, not price, before arming', async () => {
  const enabled = { COHUB_SPACE_ID: space, BANGENT_LIVE_SPACE: space, BANGENT_LIVE_PI: `authorized-platform:${route}`,
    BANGENT_LIVE_BUDGET: temporary(), BANGENT_LIVE_SDK_ROOT: '/unused', CHROMIUM_PATH: '/unused' }
  for (const env of [{}, { ...enabled, BANGENT_LIVE_SPACE: undefined }, { ...enabled, BANGENT_LIVE_PI: undefined },
    { ...enabled, CI: '1' }, { ...enabled, COHUB_SPACE_ID: crypto.randomUUID() }]) {
    expect(() => preflight(env)).toThrow('not-authorized')
  }
  expect(() => preflight({ ...enabled, HTTPS_PROXY: 'test' })).toThrow('unsafe-environment')
  expect(() => preflight(enabled)).toThrow('grant')
  for (const entries of [[{ provider, id: model, credential: 'platform' }], [{ ...platform, model: { credential: 'user' } }],
    [{ provider, id: model }, { ...platform, id: 'other' }, { ...platform, provider: 'other' }]]) {
    const f = fixture({ entries })
    expect((await f.command('ready')).status).toBe(400)
    expect(f.log.at(-1)).toMatchObject({ reason: 'model-unavailable', sdkCalls: 0 })
    expect(f.observed.calls).toBe(0)
  }
})

test('③ unarmed, self-authorization, duplicate arm, wrong key and extra choices: zero calls, zero reservations', async () => {
  for (const scenario of ['unarmed', 'agent', 'duplicate', 'key', 'choices']) {
    const f = fixture()
    expect((await f.command('ready')).ok).toBe(true)
    if (!['unarmed', 'agent'].includes(scenario)) {expect((await f.command('arm')).ok).toBe(true)}
    const denied = scenario === 'duplicate' ? f.command('arm') : scenario === 'agent' ? f.command('arm', keys.pi) :
      f.call(scenario === 'key' ? keys.control : keys.pi, scenario === 'choices' ? { n: 2 } : {})
    expect((await denied).status).toBe(400)
    expect(f.log.at(-1)).toMatchObject({ failed: true, sdkCalls: 0, reserved: 0 })
    expect(f.observed).toEqual({ calls: 0, posts: 0 })
    expect(readdirSync(f.budget)).toHaveLength(0)
  }
})

test('③ duplicate Pi arrivals before reading finishes revoke the pending send', async () => {
  const f = fixture()
  await f.command('ready')
  await f.command('arm')
  const [first, second] = await Promise.all([f.call(), f.call()])
  expect([first.status, second.status]).toEqual([400, 400])
  expect(f.log.at(-1)).toMatchObject({ attempts: 2, failed: true, sdkCalls: 0, reserved: 0 })
  expect(f.observed).toEqual({ calls: 0, posts: 0 })
})

test('③ unarmed and replayed Pi POSTs over private HTTP have zero incremental dispatches', async () => {
  for (const arm of [false, true]) {
    const f = fixture()
    await f.command('ready')
    const unix = join(temporary(), 'pi.sock')
    const server = Bun.serve({ unix, fetch: req => f.gate.handle(req, 'http://localhost') })
    try {
      const post = () => fetch(`http://localhost${path}`, { unix, method: 'POST', redirect: 'error',
        headers: { authorization: `Bearer ${keys.pi}`, 'content-type': 'application/json' }, body: JSON.stringify(request) })
      if (arm) {
        await f.command('arm')
        expect(await (await post()).text()).toContain('[DONE]')
      }
      expect((await post()).status).toBe(400)
      expect(f.log.at(-1)).toMatchObject({ reason: 'unarmed', sdkCalls: Number(arm) })
      expect(f.observed).toEqual({ calls: Number(arm), posts: Number(arm) })
    } finally {await server.stop(true)}
  }
})

test('private HTTP yields the first text while the generator is still paused; no thinking or premature finish', async () => {
  const pause = Promise.withResolvers<void>()
  const f = fixture({ pause: pause.promise })
  await f.command('ready')
  await f.command('arm')
  const unix = join(temporary(), 'pi.sock')
  const server = Bun.serve({ unix, fetch: req => f.gate.handle(req, 'http://localhost') })
  try {
    const response = await fetch(`http://localhost${path}`, { unix, method: 'POST', signal: AbortSignal.timeout(2000),
      headers: { authorization: `Bearer ${keys.pi}`, 'content-type': 'application/json' }, body: JSON.stringify(request) })
    if (!response.body) {throw new Error('missing stream')}
    const reader = response.body.getReader()
    const first = new TextDecoder().decode((await reader.read()).value)
    expect(first).toContain('"content":"x"')
    expect(first).not.toMatch(/private|DONE|"stop"/)
    expect(f.log.at(-1)).toMatchObject({ event: 'first-delta', completed: 0 })
    pause.resolve()
    let tail = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {break}
      tail += new TextDecoder().decode(value)
    }
    expect(tail).toContain('[DONE]')
    f.gate.seal()
    expect(f.gate.verify().completed).toBe(1)
  } finally {
    pause.resolve()
    await server.stop(true)
  }
})

test('③ independent re-arm streams only text, balances two sends; replay adds zero calls', async () => {
  const f = fixture()
  expect((await f.command('ready')).ok).toBe(true)
  for (let n = 1; n <= 2; n++) {
    expect((await f.command('arm')).ok).toBe(true)
    const lines = (await (await f.call()).text()).trim().split('\n\n')
    expect(lines).toHaveLength(4)
    expect(lines[0]).toContain('"role":"assistant","content":"x"')
    expect(lines[1]).toContain('"delta":{"content":"x"}')
    expect(lines[2]).toContain('"finish_reason":"stop"')
    expect(lines[3]).toBe('data: [DONE]')
    expect(lines.join('')).not.toContain('private')
    expect(f.log.at(-1)).toMatchObject({ event: 'complete', sdkCalls: n, envelope: 'unknown', compile: 'unknown' })
    expect(f.gate.verify()).toMatchObject({ completed: n, reserved: n, attempts: n, sdkCalls: n, posts: n, metas: n })
  }
  expect((await f.call()).status).toBe(400)
  expect(f.observed).toEqual({ calls: 2, posts: 2 })
  expect(f.log.at(-1)).toMatchObject({ failed: true, attempts: 3, sdkCalls: 2 })
  expect(f.gate.verify).toThrow('unbalanced')
  expect(JSON.stringify(f.log)).not.toMatch(/private|Bearer|unused|test\/id/)
})

test('a driver exit revokes an outstanding arm before agent shutdown', async () => {
  const f = fixture()
  await f.command('ready')
  await f.command('arm')
  f.gate.seal()
  expect((await f.call()).status).toBe(400)
  expect(f.observed.calls).toBe(0)
  expect(f.gate.failure).toBe('unsettled')
  expect(f.gate.verify).toThrow('unbalanced')
})

test('one authorization does not buy a transport retry, and cannot refund a spent slot', async () => {
  const f = fixture({ retry: true })
  await f.command('ready')
  await f.command('arm')
  await expect((await f.call()).text()).rejects.toThrow()
  expect(f.log.at(-1)).toMatchObject({ failed: true, sdkCalls: 1, fetchAttempts: 2, posts: 1, completed: 0 })
  expect(f.observed).toEqual({ calls: 1, posts: 1 })
  writeFileSync(join(f.budget, '2.json'), '')
  for (let slot = 3; slot <= 40; slot++) {expect(reserve(f.budget)).toBe(slot)}
  const next = fixture({ budget: f.budget })
  await next.command('ready')
  await next.command('arm')
  expect((await next.call()).status).toBe(400)
  expect(next.log.at(-1)).toMatchObject({ reason: 'budget-exhausted', sdkCalls: 0 })
  expect(next.observed.calls).toBe(0)
  expect(readdirSync(f.budget)).toHaveLength(40)
})

test('exclusive case and durable meter; a crashed reservation still counts on another head', async () => {
  const budget = temporary(), dir = join(temporary(), 'case')
  writeFileSync(join(budget, '1.json'), '')
  const audit = openCase(dir, budget, 1)
  try {
    audit.begin()
    expect(() => openCase(dir, budget, 1)).toThrow('case-unavailable')
    expect(() => openCase(join(budget, 'case'), budget, 1)).toThrow('case-path-or-count')
    audit.evidence.inspect?.([{ role: 'system', content: 'internal' }, { role: 'user', content: 'synthetic' }])
    audit.evidence.record({ event: 'reserved', slot: reserve(budget) })
    expect(() => audit.evidence.record({ event: 'armed' })).toThrow('extra-arm')
  } finally {audit.finish('extra-arm')}
  const meter = await Bun.file(join(dir, 'meter.jsonl')).text()
  expect(meter).not.toMatch(/internal|synthetic/)
  const entries: Array<unknown> = []
  for (const line of meter.trim().split('\n')) {entries.push(JSON.parse(line))}
  expect(entries).toMatchObject([
    { event: 'begin', before: 1 }, { event: 'latest-user', sha256: Bun.SHA256.hash('synthetic', 'hex') },
    { event: 'reserved', slot: 2 }, { event: 'armed' }, { event: 'result', reason: 'extra-arm', reserved: 1 },
  ])
  expect(spent(budget)).toBe(2)
  writeFileSync(join(budget, '4.json'), '')
  expect(() => spent(budget)).toThrow('budget-shape')
})

test('collect only reviewed evidence; preserve a safe failure report even if another artifact fails', () => {
  const source = temporary(), destination = temporary()
  const file = join(source, 'browser.json')
  const status = { version: 1, ok: false, reason: 'guard:http' }
  writeFileSync(file, JSON.stringify({ ...status, points: [{ request: {} }] }))
  expect(() => collect(source, destination)).toThrow('unsafe-browser-report')
  expect(readdirSync(destination)).toHaveLength(0)
  writeFileSync(file, JSON.stringify(status))
  writeFileSync(join(source, 'trace.zip'), '')
  expect(() => collect(source, destination)).toThrow('unexpected-evidence')
  expect(readdirSync(destination)).toEqual(['browser.json'])
})

test('only paired, transparent and non-interactive choice mirrors are separate from painted fields', () => {
  const surface = 'rgb(254, 254, 255)'
  const mirrors = ['checkbox', 'radio'].map(kind => ({ kind, paired: true, opacity: '0', pointerEvents: 'none' }))
  const frame = { dark: false, background: 'rgb(241, 243, 247)', surface, mirrors,
    targets: [{ fill: surface }, { fill: 'rgb(233, 237, 243)' }] }
  verifyMaterial(frame)
  for (const mirror of mirrors) {
    for (const drift of [{ kind: 'text' }, { kind: 'number' }, { paired: false }, { opacity: '1' }, { pointerEvents: 'auto' }]) {
      expect(() => verifyMaterial({ ...frame, mirrors: [{ ...mirror, ...drift }] })).toThrow('frame-mirror')
    }
  }
  for (const fill of ['rgba(0, 0, 0, 0)', '', frame.background]) {
    for (const kind of ['text', 'number', 'checkbox', 'radio']) {
      for (const disabled of [false, true]) {
        const targets = [...frame.targets, { kind, disabled, fill }]
        expect(() => verifyMaterial({ ...frame, targets })).toThrow('frame-material')
      }
    }
  }
  expect(() => verifyMaterial({ ...frame, background: surface })).toThrow('frame-material')
  expect(() => verifyMaterial({ ...frame, surface: frame.background })).toThrow('frame-material')
})

test('accept only bounded numbered parts and complete overlapping views of the same reply', () => {
  for (const suffix of ['-1', '-02', '-100', '-2-copy', '-2.png.extra']) {
    const source = temporary(), destination = temporary()
    writeFileSync(join(source, `answer-1440-dark-reply${suffix}.png`), '')
    expect(() => collect(source, destination)).toThrow('unexpected-evidence')
    expect(readdirSync(destination)).toHaveLength(0)
  }
  const frames = ['answer', 'edited', 'preview', 'follow', 'history'].flatMap(phase => [1440, 390].flatMap(width =>
    [false, true].flatMap(dark => [1, 2].map(part => ({
      phase, width, height: width === 1440 ? 900 : 844, dark, part, unsafe: false, top: 90, bottom: 610, scrollTop: (part - 1) * 400,
      box: { x: 30, y: part === 1 ? 110 : -290, width: 330, height: 900 }, clip: { x: 30, y: 110, width: 330, height: 500 },
    })))))
  const files = frameList(frames, true, 2)
  expect(files).toHaveLength(80)
  expect(files.at(-1)).toEqual({ name: 'history-390-dark-reply-2.png', width: 330, height: 500 })
  expect(() => frameList(frames.slice(0, -1), true, 2)).toThrow('shot-frame')
  expect(() => frameList(frames.slice(2), true, 2)).toThrow('shot-frame')
  expect(() => frameList([...frames, frames[0]], true, 2)).toThrow('extra-frame')
  frames[1].bottom--
  expect(() => frameList(frames, true, 2)).toThrow('shot-clip')
  frames[1].bottom++
  frames[0].clip.height = 399
  expect(() => frameList(frames, true, 2)).toThrow('shot-gap')
})

test('two local readings use one unambiguous control and never repeat the initial value', () => {
  const task = { intent: 'number', prompt: '清点展架。' } as const
  const parse = (extra: { samples?: Array<number | string | null>; value?: number; intent?: string }) => readTask(JSON.stringify({ ...task, ...extra }))
  expect(parse({ samples: [2, 4] })).toEqual({ ...task, samples: [2, 4] })
  expect(parse({ value: 5 })).toEqual({ ...task, value: 5 })
  for (const invalid of [[2], [2, 2], [2, 3, 4], [2, '4'], [2, null]]) {expect(() => parse({ samples: invalid })).toThrow('samples')}
  expect(() => parse({ samples: [2, 4], value: 5 })).toThrow('task-keys')
  expect(() => parse({ intent: 'edit', samples: [2, 4], value: 5 })).toThrow('task-keys')
  const field = { index: 0, label: '组数', kind: 'range', min: '1', max: '8', step: '1', options: [], value: '4', disabled: false,
    unavailable: undefined, group: undefined, readout: null, x: 0, y: 0, width: 100, height: 44 }
  const a = { index: 0, value: 4, display: '4' }, b = { index: 0, value: 5, display: '5' }
  expect(samplePlan([field], [4, 5])).toEqual([a, b])
  expect(samplePlan([field], [5, 4])).toEqual([a, b])
  expect(samplePlan([{ ...field, value: '2' }], [5, 4])).toEqual([b, a])
  expect(() => samplePlan([field, { ...field, label: '张数' }], [4, 5])).toThrow('ambiguous-target')
  expect(() => samplePlan([{ ...field, disabled: true }], [4, 5])).toThrow('sample-field')
  expect(() => samplePlan([field], [4, 9])).toThrow('sample-bounds')
  const choice = { ...field, kind: 'select-one', value: '4 组', options: ['4 组', '5 组'] }
  expect(samplePlan([choice], [5, 4])[0].display).toBe('4 组')
  expect(() => samplePlan([{ ...choice, options: [...choice.options, '5'] }], [5, 4])).toThrow('choice')
})

const counters = (n: number) => ({ catalog: 1, armed: false, failed: false, attempts: n, reserved: n, sdkCalls: n,
  fetchAttempts: n, posts: n, metas: n, completed: n })

const point = (phase: string, n: number) => ({ phase, clicks: n, prompts: n, settled: n, counts: counters(n), preview: 'b' })

test('reject a mislabeled, redundant or unmetered intermediate reading', () => {
  const reading = (phase: string, value: number) => ({ ...point(phase, 1), sample: { index: 0, value, display: String(value) },
    controls: [{ label: '组数', kind: 'range', disabled: false, value: String(value) }] })
  const answer = { ...point('answer', 1), controls: reading('answer', 4).controls }
  const sample = reading('sample', 3), edited = reading('edited', 5)
  const facts = { ok: true, reason: 'ok', intent: 'number', clicks: 1, prompts: 1, settled: 1, toolEvents: 0, unexpected: 0, leaks: 0,
    points: [point('ready', 0), point('before-arm', 0), answer, sample, edited, point('preview', 1), point('history', 1)],
    turns: [{ user: 'a', reply: 'b' }] }
  const verify = () => verifyFacts(facts, [Bun.SHA256.hash('a', 'hex')], counters(1))
  expect(verify).not.toThrow()
  sample.controls[0].value = '2'
  expect(verify).toThrow('sample-value')
  sample.controls[0].value = '3'
  answer.controls[0].value = '5'
  expect(verify).toThrow('sample-order')
  answer.controls[0].value = '4'
  sample.counts.sdkCalls++
  expect(verify).toThrow('checkpoint-counts')
})

test('only the latest user matches a submitted preview, with balanced counts even before sending', () => {
  const points = [point('ready', 0), point('before-arm', 0), point('answer', 1), point('edited', 1), point('preview', 1),
    point('before-arm', 1), point('answer', 2), point('history', 2)]
  const facts = { ok: true, reason: 'ok', intent: 'edit', clicks: 2, prompts: 2, settled: 2, toolEvents: 0, unexpected: 0, leaks: 0,
    points, turns: [{ user: 'a', reply: 'x' }, { user: 'c\n\nb', reply: 'y' }] }
  const final = counters(2)
  const digests = [userDigest([{ role: 'user', content: 'a' }]), userDigest([...messages,
    { role: 'user', content: [{ type: 'text', text: 'c\n\n' }, { type: 'text', text: 'b' }] }])]
  expect(() => verifyFacts(facts, digests, final)).not.toThrow()
  expect(() => verifyFacts(facts, [digests[0], userDigest(messages)], final)).toThrow('visible-user-mismatch')
  expect(() => verifyFacts({ ...facts, leaks: 1 }, digests, final)).toThrow('browser-totals')
  points[4].preview = 'z'
  expect(() => verifyFacts(facts, digests, final)).toThrow('submitted-preview')
  points[4].counts.sdkCalls++
  expect(() => verifyFacts(facts, digests, final)).toThrow('checkpoint-counts')
})

const child = join(import.meta.dir, 'offline-child.ts')
const fresh = () => prepare(temporary(), keys, ports, '/not-launched')
test('① actual agent, web and driver children only see their own allowlist; driver consumes its private socket key', async () => {
  process.env.COHUB_SYNTHETIC = 'must-not-inherit'
  const env = fresh()
  const f = fixture()
  const control = Bun.serve({ unix: env.driver.LIVE_CONTROL_SOCKET, fetch: f.gate.control })
  const common = ['HOME', 'TMPDIR', 'PATH', 'LANG', 'TZ', 'NO_COLOR', 'BANGENT_BASE_URL']
  const shared = [...common, 'BANGENT_DB', 'BANGENT_AGENT_TOKEN', 'BANGENT_ATTACHMENTS_ROOT']
  const allowed = {
    agent: [...shared, 'LIVE_PI_KEY', 'PI_CODING_AGENT_DIR', 'BANGENT_WORKSPACE_ROOT', 'BANGENT_PROVIDER', 'PI_OFFLINE',
      'BANGENT_MEMORY_IDLE_MS', 'BANGENT_AGENT_HOST', 'BANGENT_AGENT_PORT'],
    web: [...shared, 'BANGENT_AGENT_URL', 'PORT', 'BANGENT_WEB_LOOPBACK'],
    driver: [...common, 'CHROMIUM_PATH', 'LIVE_EVIDENCE'],
  }
  try {
    await supervise(env, new AbortController().signal, async start => {
      for (const role of ['agent', 'web', 'driver'] as const) {
        expect(await start(role, child).exited).toBe(0)
        const names: unknown = await Bun.file(join(env[role].HOME, 'names.json')).json()
        expect(names).toEqual(allowed[role].sort())
      }
    })
    expect(f.observed.calls).toBe(0)
    expect(env.agent.BANGENT_DB).not.toBe(fresh().agent.BANGENT_DB)
    expect(existsSync(env.agent.BANGENT_DB)).toBe(false)
    expect(await Bun.file(join(env.agent.PI_CODING_AGENT_DIR, 'models.json')).json()).toMatchObject({
      providers: { [provider]: { baseUrl: `${base}/v1`, apiKey: '$LIVE_PI_KEY' } },
    })
  } finally {
    delete process.env.COHUB_SYNTHETIC
    await control.stop(true)
  }
})

for (const when of ['immediate', 'on-stop']) {
  test(`④ detect transient HTML create + unlink in a real child (${when})`, async () => {
    const env = fresh()
    writeFileSync(join(env.agent.HOME, when), '')
    const ready = Promise.withResolvers<void>()
    const server = Bun.serve({ unix: join(env.agent.HOME, '../ready.sock'), fetch() {ready.resolve(); return new Response()} })
    try {
      await expect(supervise(env, new AbortController().signal, async start => {
        const agent = start('agent', child)
        if (when === 'immediate') {expect(await agent.exited).toBe(0)}
        else {await Promise.race([ready.promise, agent.exited])}
      })).rejects.toThrow('workspace-write')
      expect(readdirSync(env.agent.BANGENT_WORKSPACE_ROOT)).not.toContain('transient.html')
    } finally {await server.stop(true)}
  })
}
