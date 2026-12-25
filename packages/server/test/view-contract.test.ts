import { afterEach, expect, test } from 'bun:test'
import { applyRecord } from '@bangent/protocol'
import type { SessionHistory, SessionSearchAnswer, SessionSnapshot } from '@bangent/protocol'
import { agentDirOf, boot, cleanup, frames, parseTestBody, put, tempBase } from './helpers'
import type { Booted, Frame } from './helpers'

afterEach(cleanup)

const task = '周六带爸妈逛杭州，少走路'
const answer = '周六上午乘车到湖滨看西湖，午餐后在附近茶室休息，下午乘车返回。'
const program = `root = Col([heading, morning, rest])
$place = "湖滨看西湖"
heading = Title("周六少走路")
morning = Input($place, "上午乘车去", "text")
rest = Text("午餐后在附近茶室休息，下午乘车返回。")`
const view = `${answer}\n<marker>\n${program}\n⟪/view⟫`
const capable = 'compact=1&openui=2'
const env = { BANGENT_PROVIDER: 'fake', BANGENT_MEMORY_IDLE_MS: '0' }

// Script only the fake transport, by call index. The second request after a cold start goes through unchanged.
function fixture(outputs: Array<string | null>, stream = false) {
  const base = tempBase()
  put(`${agentDirOf(base)}/extensions/views.ts`, `export default function (pi) {
    const outputs = ${JSON.stringify(outputs)}
    pi.on('before_provider_request', async ({ payload }) => {
      if (payload.model !== 'fake-1') return
      const requests = Bun.file('${base}/requests.json')
      const log = await requests.exists() ? await requests.json() : []
      const marker = JSON.stringify(payload.messages[0]).match(/⟪[0-9a-f-]+:view⟫/)?.[0]
      const messages = payload.messages.filter(m => m.role !== 'system' && m.role !== 'developer')
      const output = outputs[log.length]?.replace('<marker>', marker)
      log.push({ guided: !!marker, messages, output, composition: ['Row(', 'RadioGroup(', 'Checkbox(', '@Round('].every(s => JSON.stringify(payload.messages[0]).includes(s)) })
      await Bun.write(requests, JSON.stringify(log))
      if (!output) return
      const last = payload.messages.at(-1)
      return { ...payload, messages: [...payload.messages.slice(0, -1), { ...last, content: '${stream ? '[[stream-echo]]' : '[[echo]]'}' + output }] }
    })
  }`)
  return base
}

async function read(server: Booted, id: string, query = capable) {
  const result = await server.call<SessionSnapshot>('GET', `/api/sessions/${id}?${query}`)
  expect(result.status).toBe(200)
  return result.body.view.messages.at(-1)
}

async function events(server: Booted, id: string, cursor: string, query = capable, stop = false) {
  const stream = await server.request('GET', `/api/sessions/${id}/events?${query}`, undefined, { 'last-event-id': cursor })
  const seen: Array<Frame> = []
  let deltas = 0
  for await (const frame of frames(stream)) {
    seen.push(frame)
    const { record } = frame
    if (record.type === 'message_update' && record.assistantMessageEvent.type === 'text_delta' && ++deltas === 3 && stop) {
      expect(JSON.stringify((await server.snapshot(id)).view.streaming)).not.toMatch(/⟪|\$place|root =/)
      expect((await server.call('POST', `/api/sessions/${id}/abort`, {})).status).toBe(200)
    }
    if (record.type === 'agent_settled') {return seen}
  }
  throw new Error('Missing settled run')
}

async function ask(server: Booted, id: string, prompt: string, stop = false) {
  const cursor = (await server.snapshot(id)).cursor ?? ''
  expect((await server.prompt(id, prompt)).status).toBe(200)
  const seen = await events(server, id, cursor, capable, stop)
  expect(JSON.stringify(seen.filter(({ record }) => record.type === 'message_update' || record.type === 'message_start'))).not.toMatch(/⟪|⟫|\$place/)
  return { cursor, seen }
}

test('one Pi reply survives disk and cold replay; the next provider request gets the answer alone', async () => {
  const base = fixture([view, null])
  let server = await boot(base, { env })
  try {
    const id = await server.session()
    const { cursor, seen } = await ask(server, id, task)
    const reply = { role: 'assistant', content: [{ type: 'text', text: answer }], stopReason: 'stop', bangentView: { version: 2, program } }
    expect(seen.map(frame => frame.record)).toContainEqual(expect.objectContaining({ type: 'message_end', message: expect.objectContaining(reply) }))
    expect(await read(server, id)).toMatchObject(reply)
    for (const query of ['', 'openui=2', 'compact=1', 'compact=1&openui=1', `${capable}&openui=2`, `${capable}&compact=1`, 'compact=1&openui=02', `${capable}&trace=summary`]) {
      const text = JSON.stringify([await read(server, id, query), await events(server, id, cursor, query)])
      expect(text).toContain(answer)
      expect(text).not.toMatch(/⟪|⟫|bangentView|\$place/)
    }
    const path = server.pi.hosts.get(id)?.sessionFile
    if (!path) {throw new Error('Missing Pi file')}
    await server.close()
    const disk = await Bun.file(path).text()
    expect(disk).not.toMatch(/⟪|⟫/)
    expect(disk.trim().split('\n').map(line => parseTestBody(line))).toContainEqual(expect.objectContaining({ type: 'message', message: expect.objectContaining(reply) }))
    server = await boot(base, { env })
    expect(await read(server, id)).toMatchObject(reply)
    const change = '上午改为：乘车去湖滨公园。下午下雨，别改上午。'
    await ask(server, id, change)
    expect(await read(server, id)).toMatchObject({ content: [{ text: `ack: ${change}` }] })
    const log = parseTestBody<Array<{ guided: boolean; messages: Array<unknown> }>>(await Bun.file(`${base}/requests.json`).text())
    expect(log.map(item => item.guided)).toEqual([true, true])
    expect(JSON.stringify(log[1].messages)).not.toMatch(/⟪|⟫|bangentView|\$place/)
    expect(log[1].messages).toContainEqual(expect.objectContaining({ role: 'assistant', content: answer }))
  } finally {await server.close()}
}, 20_000)

test('no prompt gate: same task as Markdown, code as code, invalid or truncated program as text', async () => {
  const plain = `**建议**：${answer}`
  const code = '```openui-live\nroot = Col([t])\nt = Text("example")\n```\n这是完整代码。'
  const base = fixture([plain, code, view.replace('Title(', 'Fetch('), view.split('⟪/')[0]])
  const server = await boot(base, { env })
  try {
    const id = await server.session()
    for (const [prompt, text] of [[task, plain], ['给我一个 openui-live 围栏的完整代码示例，并解释每一行。', code], [task, answer], [task, answer]]) {
      await ask(server, id, prompt)
      const last = await read(server, id)
      expect(last).toMatchObject({ content: [{ text }] })
      expect(last).not.toHaveProperty('bangentView')
    }
    const log = parseTestBody<Array<{ guided: boolean }>>(await Bun.file(`${base}/requests.json`).text())
    expect(log.map(item => item.guided)).toEqual([true, true, true, true])
  } finally {await server.close()}
}, 20_000)

const quantities = `root = Col([inputs, total])
$count = 2
$unit = "克"
inputs = Row([people, measure])
people = Input($count, "人数", "number")
measure = RadioGroup($unit, ["克", "千克"], "单位")
total = Text("面粉 " + @Round($count * ($unit == "克" ? 100 : 0.1), 2) + $unit)`
const amount = '两人需面粉 200 克。'
const recipe = `${amount}\n<marker>\n${quantities}\n⟪/view⟫`

test('snapshot inside a hidden view, reconnect and queued prompt converge without mixing two answers', async () => {
  const base = fixture([view, recipe], true)
  const server = await boot(base, { env })
  try {
    const id = await server.session()
    const path = `/api/sessions/${id}`
    const cursor = (await server.snapshot(id)).cursor ?? ''
    expect((await server.prompt(id, task)).status).toBe(200)
    const stream = await server.request('GET', `${path}/events?${capable}&cursor=${cursor}`)
    let deltas = 0
    for await (const { record } of frames(stream)) {
      if (record.type === 'message_update' && record.assistantMessageEvent.type === 'text_delta' && ++deltas === 3) {break}
    }
    expect(deltas).toBe(3)
    const mid = (await server.call<SessionSnapshot>('GET', `${path}?${capable}`)).body
    expect(mid.view.streaming).toMatchObject({ interactiveReply: false, content: [{ text: answer + '\n' }] })
    expect(JSON.stringify(mid)).not.toMatch(/⟪|⟫|\$place|bangentView/)
    expect((await server.prompt(id, '两个人的面粉用量', { behavior: 'followUp', requestId: 'more' })).body).toEqual({ disposition: 'queued' })
    const replay = await events(server, id, mid.cursor ?? '')
    const resumed = replay.reduce((state, frame) => applyRecord(state, frame.record), mid.view)
    const final = (await server.call<SessionSnapshot>('GET', `${path}?${capable}`)).body.view
    expect(resumed.messages).toEqual(final.messages)
    expect(final.messages.filter(m => m.role === 'assistant')).toMatchObject([
      { content: [{ text: answer }], bangentView: { version: 2, program } },
      { content: [{ text: amount }], bangentView: { version: 2, program: quantities } },
    ])
    expect(JSON.stringify(replay.filter(({ record }) => record.type === 'message_update'))).not.toMatch(/⟪|⟫|\$place|\$count/)
    expect(JSON.stringify(await events(server, id, mid.cursor ?? '', 'compact=1&openui=1'))).not.toMatch(/⟪|⟫|\$place|\$count|bangentView/)
    const requestLog = parseTestBody<Array<{ composition: boolean; messages: Array<unknown> }>>(await Bun.file(`${base}/requests.json`).text())
    expect(requestLog.map(row => row.composition)).toEqual([true, true])
    expect(JSON.stringify(requestLog[1].messages)).not.toMatch(/bangentView|interactiveReply|⟪|\$place/)
    expect((await server.call<SessionSearchAnswer>('POST', `${path}/search`, { query: '$count' })).body.hits).toEqual([])
    const hit = (await server.call<SessionSearchAnswer>('POST', `${path}/search`, { query: '需面粉' })).body.hits[0]
    for (const direction of [`before=${hit.before}`, `after=${hit.before.split(':')[0]}:${hit.messageIndex}`]) {
      const history = `${path}/history?${direction}&${capable}`
      expect((await server.call<SessionHistory>('GET', history)).body.messages.at(-1)).toMatchObject({ bangentView: { program: quantities } })
      expect(await (await server.request('GET', `${history}&openui=1`)).text()).not.toMatch(/bangentView|\$count|\$place/)
    }
    expect((await server.call('PATCH', path, { shared: true })).status).toBe(200)
    const shared = await (await server.api.fetch(new Request(`http://localhost/api/shared/sessions/${id}?${capable}`))).text()
    expect(shared).toContain(amount)
    expect(shared).not.toMatch(/⟪|⟫|bangentView|\$count|\$place/)
  } finally {await server.close()}
}, 20_000)

test('same words and same fence, but old Pi history is a v1 control and new Markdown is searchable code', async () => {
  const prompt = 'Show an editable budget.'
  const source = 'Total 5.\n\n```openui-live\nroot = Col([amount])\n$cost = 5\namount = Input($cost, "Cost", "number")\n```'
  const base = fixture([source, source, view])
  let server = await boot(base, { env })
  try {
    const id = await server.session()
    const path = `/api/sessions/${id}`
    await ask(server, id, prompt)
    const file = server.pi.hosts.get(id)?.sessionFile
    if (!file) {throw new Error('Expected the isolated Pi session file')}
    await server.close()
    // Reproduce an unversioned historical Pi record without adding a test-only path in the server.
    const old = await Bun.file(file).text()
    expect(old).toContain('"interactiveReply":false')
    await Bun.write(file, old.replace('"interactiveReply":false,', ''))
    server = await boot(base, { env })
    expect(await read(server, id)).toMatchObject({ interactiveReply: true, content: [{ text: source }] })
    expect(await read(server, id, 'compact=1')).toMatchObject({ content: [{ text: 'Total 5.' }] })
    const { cursor } = await ask(server, id, prompt)
    for (const mode of [capable, 'compact=1', 'compact=1&openui=1', 'trace=summary']) {
      expect(await read(server, id, mode)).toMatchObject({ interactiveReply: false, content: [{ text: source }] })
      const replay = await events(server, id, cursor, mode)
      expect(replay.filter(({ record }) => record.type === 'message_end').map(frame => frame.record)).toContainEqual(expect.objectContaining({ type: 'message_end', message: expect.objectContaining({ interactiveReply: false }) }))
      expect(JSON.stringify(replay)).toContain('$cost')
    }
    const hits = (await server.call<SessionSearchAnswer>('POST', `${path}/search`, { query: '$cost' })).body.hits
    const lastIndex = (await server.snapshot(id)).view.messages.length - 1
    expect(hits.map(hit => hit.messageIndex)).toEqual([lastIndex, lastIndex])
    await ask(server, id, task)
    expect(await read(server, id)).toMatchObject({ bangentView: { program } })
    await server.close()
    const saved = await Bun.file(file).text()
    await Bun.write(file, saved.replace('"program":"root = Col', '"program":"root = Fetch'))
    server = await boot(base, { env })
    const invalid = await read(server, id)
    expect(invalid).not.toHaveProperty('bangentView')
    expect(invalid).toMatchObject({ content: [{ text: answer }] })
  } finally {await server.close()}
}, 20_000)

test('stale, malformed and repeated boundaries never promote an incomplete display; normal punctuation is literal', async () => {
  const literal = '括号 ⟪示例⟫ 以及单个 ⟪'
  const outputs = [view.replace('<marker>', '⟪stale:view⟫'), view.replace('<marker>', '⟪00000000-0000-0000-0000-000000000000:viwe⟫'), view + '\n' + view, view + ' tail', literal]
  const server = await boot(fixture(outputs), { env })
  try {
    const id = await server.session()
    for (const output of outputs) {
      if (output === literal) {
        const cursor = (await server.snapshot(id)).cursor ?? ''
        await server.prompt(id, '照抄标点')
        await events(server, id, cursor)
      } else {await ask(server, id, task)}
      const last = await read(server, id)
      expect(last).toMatchObject({ content: [{ text: output === literal ? literal : answer }] })
      expect(last).not.toHaveProperty('bangentView')
    }
  } finally {await server.close()}
}, 20_000)

test('a view with no answer is not promoted or persisted as source, and readers get a local failure notice', async () => {
  const server = await boot(fixture([view.slice(answer.length + 1)]), { env })
  try {
    const id = await server.session()
    const { cursor } = await ask(server, id, task)
    for (const query of [capable, 'compact=1', 'compact=1&openui=1', 'trace=summary']) {
      const text = 'This interactive reply cannot be displayed. Please try again.'
      const last = await read(server, id, query)
      expect(last).toMatchObject({ content: [{ text }] })
      expect(last).not.toHaveProperty('bangentView')
      const frames = await events(server, id, cursor, query)
      expect(frames.filter(frame => JSON.stringify(frame).includes(text)).map(frame => frame.record.type)).toEqual(['message_end'])
    }
    const file = server.pi.hosts.get(id)?.sessionFile
    if (!file) {throw new Error('Expected the isolated Pi session file')}
    expect(await Bun.file(file).text()).not.toMatch(/⟪|⟫|\$place|bangentView|cannot be displayed/)
  } finally {await server.close()}
}, 20_000)

test('Stop in the view does not expose the fragment or publish a partial program', async () => {
  const server = await boot(fixture([view], true), { env })
  try {
    const id = await server.session()
    const { seen } = await ask(server, id, task, true)
    expect(JSON.stringify(seen)).not.toMatch(/⟪|⟫|bangentView|\$place/)
    expect(await read(server, id)).toMatchObject({ stopReason: 'aborted', content: [{ text: answer }] })
  } finally {await server.close()}
}, 20_000)
