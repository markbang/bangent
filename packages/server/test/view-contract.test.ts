import { afterEach, expect, test } from 'bun:test'
import type { SessionSnapshot } from '@bangent/protocol'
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
      log.push({ guided: !!marker, messages, output })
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

test('Stop in the view does not expose the fragment or publish a partial program', async () => {
  const server = await boot(fixture([view], true), { env })
  try {
    const id = await server.session()
    const { seen } = await ask(server, id, task, true)
    expect(JSON.stringify(seen)).not.toMatch(/⟪|⟫|bangentView|\$place/)
    expect(await read(server, id)).toMatchObject({ stopReason: 'aborted', content: [{ text: answer }] })
  } finally {await server.close()}
}, 20_000)
