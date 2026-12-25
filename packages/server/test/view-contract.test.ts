import { afterEach, expect, spyOn, test } from 'bun:test'
import { answerEditText, answerReaderHeader, applyRecord, loginGenerationHeader, paths } from '@bangent/protocol'
import type { CurrentAnswer, ForkPoints, SessionAnswer, SessionHistory, SessionSearchAnswer, SessionSnapshot } from '@bangent/protocol'
import { agentDirOf, boot, cleanup, follow, frames, parseTestBody, put, tempBase } from './helpers'
import type { Booted, Frame } from './helpers'
import { ownerEmail, ownerPassword } from './auth/helpers'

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
    const reply = { role: 'assistant', content: [{ type: 'text', text: answer }], stopReason: 'stop', bangentView: expect.objectContaining({ version: 2, program, id: expect.any(String) }) }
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

const trip = `上午 09:00 出发，午餐吃面，下午游湖。
<marker>
root = Col([a, b, c])
$time = "09:00"
$food = "吃面"
$plan = "游湖"
a = Input($time, "上午出发", "text")
b = Input($food, "午餐", "text")
c = Input($plan, "下午", "text")
⟪/view⟫`
const proposal = `建议下午改去茶室。上午和午餐不变。
<marker>
Replace("下午", "去茶室")
⟪/view⟫`

async function current(server: Booted, id: string) {
  const { body } = await server.call<SessionSnapshot>('GET', `${paths.session(id)}?${capable}`)
  if (!body.view.currentAnswer) {throw new Error('No current answer')}
  return body.view.currentAnswer
}

function baseline({ id, revision }: CurrentAnswer) {return { id, revision }}
function values(answer: CurrentAnswer) {return Object.fromEntries(answer.values.map(item => [item.name, item.value]))}

const privateDraft = /⟪|⟫|Replace\(|\$time|bangent(?:Change|View|Proposal|_answer)|currentAnswer|proposalId|undoId|fingerprint/

test('Pi commits the readable edit, not the suggestion. One explicit replacement and its undo survive cold reads without inference', async () => {
  const base = fixture([trip, '已收到。', '如果下雨，可以去茶室。', proposal, '仍然 10:30 出发。'])
  let server = await boot(base, { env })
  try {
    const id = await server.session()
    const path = paths.session(id)
    await ask(server, id, task)
    const initial = await current(server, id)
    expect(await read(server, id)).toMatchObject({ bangentView: { id: initial.id } })
    const changes = [{ name: 'time', value: '10:30' }]
    const lines = answerEditText(initial, changes)
    expect(lines).toBe('上午出发：10:30')
    const text = '按这个时间。'
    const submission = { requestId: 'manual', text, behavior: 'answerEdit', answerEdit: { ...baseline(initial), changes } }
    const submit = () => server.call('POST', paths.prompt(id), submission)
    expect((await server.call('PUT', paths.draft(id), { draft: ` ${text} ` })).status).toBe(200)
    const from = (await server.call<SessionSnapshot>('GET', `${path}?${capable}`)).body
    expect(await submit()).toEqual({ status: 200, body: { disposition: 'started' } })
    const file = server.pi.hosts.get(id)?.sessionFile
    if (!file) {throw new Error('Expected Pi file')}
    const saved = await Bun.file(file).text()
    expect(saved).toContain(JSON.stringify(`${text}\n\n${lines}`))
    expect(saved).toContain('"bangentChange"')
    expect((await server.snapshot(id)).draft).toBe('')
    const replay = await events(server, id, from.cursor ?? '')
    const afterEdit = await current(server, id)
    expect(replay.reduce((state, frame) => applyRecord(state, frame.record), from.view).currentAnswer).toEqual(afterEdit)
    expect(values(afterEdit)).toEqual({ time: '10:30', food: '吃面', plan: '游湖' })
    expect(afterEdit.undo).toBeUndefined()
    await server.close()
    server = await boot(base, { env })
    expect(await current(server, id)).toEqual(afterEdit)
    expect((await server.snapshot(id)).draft).toBe('')
    await server.call('PUT', paths.draft(id), { draft: text })
    expect((await submit()).status).toBe(200)
    expect((await server.snapshot(id)).draft).toBe(text)
    expect((await server.call('POST', paths.prompt(id), { ...submission, requestId: 'stale' })).status).toBe(409)
    await ask(server, id, '如果下午下雨呢？')
    expect(await current(server, id)).toEqual(afterEdit)
    const { cursor, seen } = await ask(server, id, '下午下雨，别改上午。')
    const proposed = await current(server, id)
    expect(proposed).toEqual({ ...afterEdit, proposal: { proposalId: expect.any(String), change: { name: 'plan', value: '去茶室' } } })
    expect(await read(server, id)).toMatchObject({ bangentProposal: { ...baseline(proposed), ...proposed.proposal } })
    expect(JSON.stringify(seen.filter(frame => frame.record.type === 'message_update'))).not.toMatch(privateDraft)
    for (const mode of ['', 'compact=1', 'compact=1&openui=1', `${capable}&trace=summary`]) {
      const snapshot = await (await server.request('GET', `${path}?${mode}`)).text()
      const stream = await events(server, id, cursor, mode)
      expect(snapshot).toContain(lines)
      expect(JSON.stringify([snapshot, stream])).not.toMatch(privateDraft)
    }
    const accept = { ...baseline(proposed), action: 'accept', requestId: 'accept', proposalId: proposed.proposal?.proposalId }
    const access = server.pi.platformAccess
    if (!access) {throw new Error('Expected platform access')}
    for (const key of [access.ownerKey, access.sessionKey(id)]) {
      const headers = { authorization: `Bearer ${key}`, [answerReaderHeader]: 'zh' }
      const restricted = await server.api.fetch(new Request(`http://localhost${path}?${capable}`, { headers }))
      expect(restricted.status).toBe(200)
      expect(await restricted.text()).not.toMatch(privateDraft)
      const edit = { ...submission, requestId: 'tool', answerEdit: { ...baseline(proposed), changes: [{ name: 'food', value: '别的' }] } }
      const send = (url: string, body: unknown) => server.api.fetch(new Request(`http://localhost${url}`, { method: 'POST', headers, body: JSON.stringify(body) }))
      expect((await send(paths.prompt(id), edit)).status).toBe(403)
      expect([401, 403]).toContain((await send(paths.answer(id), accept)).status)
    }
    const change = async (body: unknown) => {
      const response = await server.request('POST', paths.answer(id), body, { 'accept-language': 'zh' })
      return { status: response.status, body: parseTestBody<{ currentAnswer: CurrentAnswer }>(await response.text()) }
    }
    expect((await change({ ...accept, proposalId: 'other' })).status).toBe(409)
    expect((await change({ ...accept, value: 'other' })).status).toBe(400)
    const headers = { origin: 'http://localhost', 'content-type': 'application/json' }
    const incoming = { method: 'POST', headers, body: JSON.stringify(accept) }
    const url = `http://localhost${paths.answer(id)}`
    expect((await server.api.fetch(new Request(url, incoming))).status).toBe(401)
    const login = await server.api.fetch(new Request(`http://localhost${paths.login}`, { method: 'POST', headers, body: JSON.stringify({ email: ownerEmail, password: ownerPassword }) }))
    const cookie = login.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
    const me = await server.api.fetch(new Request(`http://localhost${paths.me}`, { headers: { cookie } }))
    const generation = me.headers.get(loginGenerationHeader) ?? ''
    const denied = await server.api.fetch(new Request(url, { ...incoming, headers: { ...headers, cookie, [loginGenerationHeader]: generation } }))
    expect(denied.status).toBe(403)
    expect(await denied.text()).toContain('"csrf"')
    expect((await server.request('POST', paths.answer(id), accept, { origin: 'http://other.test' })).status).toBe(403)
    const applied = await change(accept)
    expect(applied.status).toBe(200)
    expect(await change(accept)).toEqual(applied)
    expect((await change({ ...accept, requestId: 'late' })).status).toBe(409)
    const confirmed = applied.body.currentAnswer
    expect(values(confirmed)).toEqual({ time: '10:30', food: '吃面', plan: '去茶室' })
    expect(confirmed.proposal).toBeUndefined()
    expect(confirmed.undo?.change).toEqual({ name: 'plan', value: '游湖' })
    expect(await read(server, id, 'compact=1')).toMatchObject({ role: 'user', content: '已应用：下午：去茶室' })
    await server.close()
    server = await boot(base, { env })
    expect(await current(server, id)).toEqual(confirmed)
    expect(await change(accept)).toEqual(applied)
    const undo = { ...baseline(confirmed), action: 'undo', requestId: 'undo', undoId: confirmed.undo?.undoId }
    const reverted = await change(undo)
    expect(reverted.status).toBe(200)
    expect(await change(undo)).toEqual(reverted)
    expect(values(reverted.body.currentAnswer)).toEqual(values(afterEdit))
    expect(reverted.body.currentAnswer.undo).toBeUndefined()
    expect(await read(server, id, 'trace=summary')).toMatchObject({ role: 'user', content: '已撤销，恢复为：下午：游湖' })
    await server.close()
    server = await boot(base, { env })
    expect(await current(server, id)).toEqual(reverted.body.currentAnswer)
    await ask(server, id, '现在几点出发？')
    const requests = parseTestBody<Array<{ messages: Array<unknown> }>>(await Bun.file(`${base}/requests.json`).text())
    expect(requests.length).toBe(5)
    expect(JSON.stringify(requests.map(row => row.messages))).not.toMatch(privateDraft)
    for (const request of requests.slice(1)) {
      expect(request.messages).toContainEqual(expect.objectContaining({ role: 'user', content: 'Current draft facts:\n上午出发：10:30\n午餐：吃面\n下午：游湖' }))
    }
    const disk = await Bun.file(file).text()
    expect(disk.match(/"bangentChange"/g)).toHaveLength(3)
    expect(disk).not.toMatch(/⟪|⟫|Current draft facts|Replace\(/)
    expect((await server.snapshot(id)).draft).toBe(text)
    expect(JSON.stringify(await server.snapshot(id))).not.toMatch(privateDraft)
  } finally {await server.close()}
}, 30_000)

test('only one change can win a mail baseline; a later manual change to the same field retires its undo', async () => {
  const mail = `您好，烦请于 15 日前支付。\n<marker>
root = Col([opening, body, when])
$due = "15 日"
$intro = "您好，"
opening = Input($intro, "开头", "text")
body = Text("烦请按期支付。")
when = Input($due, "截止日期", "text")
⟪/view⟫`
  const suggest = `建议改为王经理，您好！\n<marker>\nReplace("开头", "王经理，您好！")\n⟪/view⟫`
  const base = fixture([mail, suggest, '知道了。', suggest, '好的。'])
  const server = await boot(base, { env })
  try {
    const id = await server.session()
    await ask(server, id, '帮我写一封催款邮件。')
    const initial = await current(server, id)
    const text = '请只改开头。'
    const changes = [{ name: 'due', value: '18 日' }]
    const submit = { requestId: 'date', text, behavior: 'answerEdit', answerEdit: { ...baseline(initial), changes } }
    const post = (body: unknown) => server.call('POST', paths.prompt(id), body)
    await server.call('PUT', paths.draft(id), { draft: text })
    for (const invalid of [{ requestId: undefined }, { behavior: undefined }, { behavior: 'followUp' }, { answerEdit: undefined }, { text: '/brief' }, { text: ' !cmd' }]) {
      expect((await post({ ...submit, ...invalid })).status).toBe(400)
    }
    for (const invalid of [[...changes, ...changes], [{ name: 'intro', value: 1 }], [{ name: 'due', value: '<b>' }], [{ name: 'due', value: '15 日' }]]) {
      expect((await post({ ...submit, answerEdit: { ...baseline(initial), changes: invalid } })).status).toBe(409)
    }
    expect((await server.snapshot(id)).draft).toBe(text)
    const cursor = (await server.snapshot(id)).cursor ?? ''
    const results = await Promise.all([post(submit), post(submit), post({ ...submit, requestId: 'other' })])
    expect(results.map(result => result.status)).toEqual([200, 200, 409])
    await events(server, id, cursor)
    const proposed = await current(server, id)
    expect(values(proposed)).toEqual({ due: '18 日', intro: '您好，' })
    const action = (body: unknown) => server.call<{ currentAnswer: CurrentAnswer }>('POST', paths.answer(id), body)
    const accept = { ...baseline(proposed), proposalId: proposed.proposal?.proposalId, action: 'accept', requestId: 'opening' }
    const other = await server.session()
    expect((await server.call('POST', paths.answer(other), accept)).status).toBe(409)
    const applied = await action(accept)
    expect(applied.status).toBe(200)
    expect(values(applied.body.currentAnswer)).toEqual({ due: '18 日', intro: '王经理，您好！' })
    const undo = { ...baseline(applied.body.currentAnswer), action: 'undo', requestId: 'restore', undoId: applied.body.currentAnswer.undo?.undoId }
    expect(values((await action(undo)).body.currentAnswer)).toEqual({ due: '18 日', intro: '您好，' })
    await ask(server, id, '先看看现在的日期。')
    await ask(server, id, text)
    const next = await current(server, id)
    const accepted = await action({ ...baseline(next), proposalId: next.proposal?.proposalId, action: 'accept', requestId: 'again' })
    const state = accepted.body.currentAnswer
    const before = (await server.snapshot(id)).cursor ?? ''
    expect((await post({ ...submit, text: '', requestId: 'new', answerEdit: { ...baseline(state), changes: [{ name: 'intro', value: '朋友你好，' }] } })).status).toBe(200)
    await events(server, id, before)
    const updated = await current(server, id)
    expect(updated.undo).toBeUndefined()
    expect((await action({ ...baseline(updated), action: 'undo', requestId: 'late', undoId: state.undo?.undoId })).status).toBe(409)
    expect(values(updated)).toEqual({ due: '18 日', intro: '朋友你好，' })
    const log = parseTestBody<Array<{ messages: Array<unknown> }>>(await Bun.file(`${base}/requests.json`).text())
    expect(log.length).toBe(5)
    expect(log[2].messages).toContainEqual(expect.objectContaining({ role: 'user', content: 'Current draft facts:\n开头：您好，\n截止日期：18 日' }))
  } finally {await server.close()}
}, 20_000)

test('clone, fork and compaction use Pi history, not the latest live view or the retained transcript page', async () => {
  const base = fixture([trip, proposal, '仍是上午 10:30、午餐吃面、下午去茶室。'])
  put(`${agentDirOf(base)}/settings.json`, { compaction: { keepRecentTokens: 1 } })
  put(`${agentDirOf(base)}/extensions/summary.ts`, `export default function (pi) {
    pi.on('session_before_compact', ({ branchEntries, preparation }) => {
      const last = branchEntries.findLast(e => e.type === 'message')
      return { compaction: { summary: '已讨论出行。', firstKeptEntryId: last.id, tokensBefore: preparation.tokensBefore } }
    })
  }`)
  let server = await boot(base, { env })
  try {
    const id = await server.session()
    await ask(server, id, task)
    const initial = await current(server, id)
    const edit = { requestId: 'adjust', behavior: 'answerEdit', text: '只改下午。', answerEdit: { ...baseline(initial), changes: [{ name: 'time', value: '10:30' }] } }
    const before = await server.snapshot(id)
    expect((await server.call('POST', paths.prompt(id), edit)).status).toBe(200)
    await events(server, id, before.cursor ?? '')
    const proposed = await current(server, id)
    const action = { ...baseline(proposed), action: 'accept', requestId: 'go', proposalId: proposed.proposal?.proposalId }
    const copy = (await server.call<SessionAnswer>('POST', paths.clone(id))).body.session.id
    const inherited = await current(server, copy)
    expect(values(inherited)).toEqual(values(proposed))
    expect(inherited.revision).not.toBe(proposed.revision)
    expect((await server.call('POST', paths.answer(copy), action)).status).toBe(409)
    expect((await server.call('POST', paths.prompt(copy), edit)).status).toBe(409)
    const points = (await server.call<ForkPoints>('GET', paths.forkPoints(copy))).body.messages
    const fork = (await server.call<SessionAnswer>('POST', paths.fork(copy), { entryId: points[1].entryId })).body.session.id
    const earlier = await current(server, fork)
    expect(values(earlier)).toEqual(values(initial))
    expect(earlier.proposal).toBeUndefined()
    expect((await server.call('POST', paths.answer(fork), action)).status).toBe(409)
    expect(await current(server, id)).toEqual(proposed)
    expect((await server.call('POST', paths.answer(id), action)).status).toBe(200)
    const applied = await current(server, id)
    expect(values(applied)).toEqual({ time: '10:30', food: '吃面', plan: '去茶室' })
    expect((await server.call('PATCH', paths.session(id), { shared: true })).status).toBe(200)
    const share = async () => (await server.api.fetch(new Request(`http://localhost${paths.sharedSession(id)}?${capable}`))).text()
    const shared = await share()
    expect(shared).toContain('上午出发：10:30')
    expect(shared).toContain('Applied: 下午：去茶室')
    expect(shared).not.toMatch(privateDraft)
    await server.close()
    server = await boot(base, { env })
    expect(await share()).toBe(shared)
    const from = await server.snapshot(id)
    expect((await server.call('POST', paths.compact(id), {})).status).toBe(202)
    await follow(server, id, (_, record) => record.type === 'bangent_messages', { from })
    const messages = (await server.snapshot(id)).view.messages
    expect(messages.some(message => message.role === 'compactionSummary')).toBe(true)
    expect(JSON.stringify(messages)).not.toContain('10:30')
    expect(await current(server, id)).toEqual(applied)
    await server.close()
    server = await boot(base, { env })
    expect(await current(server, id)).toEqual(applied)
    await ask(server, id, '现在的安排是什么？')
    const log = parseTestBody<Array<{ messages: Array<unknown> }>>(await Bun.file(`${base}/requests.json`).text())
    expect(log[2].messages).toContainEqual(expect.objectContaining({ content: 'Current draft facts:\n上午出发：10:30\n午餐：吃面\n下午：去茶室' }))
    expect(JSON.stringify(log[2].messages)).not.toMatch(privateDraft)
  } finally {await server.close()}
}, 30_000)

test('intercepted input is not a receipt, and a concurrently synchronized draft survives an accepted prompt and Stop', async () => {
  const base = fixture([trip, proposal], true)
  put(`${agentDirOf(base)}/extensions/hold.ts`, `export default function (pi) {
    let count = 0
    pi.on('input', async (_, ctx) => {
      count++
      if (count === 2) return { action: 'handled' }
      if (count === 3) await ctx.ui.confirm('Test', 'Continue?')
    })
  }`)
  let server = await boot(base, { env })
  try {
    const id = await server.session()
    await ask(server, id, task)
    const initial = await current(server, id)
    const text = '只改下午。'
    const edit = { requestId: 'held', behavior: 'answerEdit', text, answerEdit: { ...baseline(initial), changes: [{ name: 'time', value: '10:30' }] } }
    await server.call('PUT', paths.draft(id), { draft: text })
    expect((await server.call('POST', paths.prompt(id), edit)).status).toBe(409)
    const from = await server.snapshot(id)
    expect(from.view.promptReceipts).not.toContain(edit.requestId)
    expect(from.draft).toBe(text)
    expect(JSON.stringify(from)).not.toContain('10:30')
    expect(await current(server, id)).toEqual(initial)
    const pending = server.call('POST', paths.prompt(id), edit)
    const dialog = await follow(server, id, view => !!view.dialogs.length, { from })
    expect(dialog.view.promptReceipts).not.toContain(edit.requestId)
    expect((await server.call('POST', paths.prompt(id), { ...edit, requestId: 'race' })).status).toBe(409)
    await server.call('PUT', paths.draft(id), { draft: '来自另一窗口的新草稿' })
    expect((await server.call('POST', paths.ui(id, dialog.view.dialogs[0].id), { confirmed: true })).status).toBe(200)
    expect((await pending).status).toBe(200)
    const replay = await events(server, id, dialog.last, capable, true)
    expect(replay.filter(frame => frame.record.type === 'bangent_prompt_taken')).toHaveLength(1)
    expect(JSON.stringify(replay)).not.toMatch(/Replace\(|bangentChange|bangentProposal/)
    const retained = await current(server, id)
    expect(values(retained)).toEqual({ time: '10:30', food: '吃面', plan: '游湖' })
    expect(retained.proposal).toBeUndefined()
    expect(await read(server, id)).toMatchObject({ stopReason: 'aborted' })
    await server.close()
    server = await boot(base, { env })
    expect(await current(server, id)).toEqual(retained)
    expect((await server.snapshot(id)).draft).toBe('来自另一窗口的新草稿')
  } finally {await server.close()}
}, 25_000)

test('rewind keeps abandoned answer writes out of the new branch and its provider input', async () => {
  const base = fixture([trip, proposal, '还是原来的时间。'])
  put(`${agentDirOf(base)}/extensions/rewind.ts`, `export default function (pi) {
    pi.registerCommand('rewind', { handler: async (_, ctx) => {
      const last = ctx.sessionManager.getBranch().findLast(e => e.type === 'message' && e.message.role === 'user')
      await ctx.navigateTree(last.id)
    } })
  }`)
  const server = await boot(base, { env })
  try {
    const id = await server.session()
    await ask(server, id, task)
    const initial = await current(server, id)
    const edit = { requestId: 'abandoned', behavior: 'answerEdit', text: '只改下午。', answerEdit: { ...baseline(initial), changes: [{ name: 'time', value: '10:30' }] } }
    const from = await server.snapshot(id)
    expect((await server.call('POST', paths.prompt(id), edit)).status).toBe(200)
    await events(server, id, from.cursor ?? '')
    const proposed = await current(server, id)
    expect(proposed.proposal).toBeDefined()
    expect((await server.prompt(id, '/rewind')).status).toBe(200)
    expect(await current(server, id)).toEqual(initial)
    expect((await server.snapshot(id)).view.promptReceipts).not.toContain('abandoned')
    expect((await server.call('POST', paths.prompt(id), edit)).status).toBe(409)
    expect((await server.call('POST', paths.answer(id), { ...baseline(proposed), action: 'accept', proposalId: proposed.proposal?.proposalId, requestId: 'late' })).status).toBe(409)
    await ask(server, id, '原时间是多少？')
    const log = parseTestBody<Array<{ messages: Array<unknown> }>>(await Bun.file(`${base}/requests.json`).text())
    expect(JSON.stringify(log[2].messages)).not.toMatch(/10:30|去茶室/)
    expect(JSON.stringify(log[2].messages)).toContain('上午出发：09:00')
  } finally {await server.close()}
}, 15_000)

test('only readable exchanges reach the memory extractor, including confirmation but not the view or a local draft', async () => {
  const base = fixture([trip, proposal, '好的。'])
  const server = await boot(base, { env: { ...env, BANGENT_MEMORY_IDLE_MS: '5' } })
  try {
    const memory = server.pi.memory
    if (!memory) {throw new Error('Expected project memory')}
    const ready = Promise.withResolvers<string>()
    const capture = spyOn(memory.engine, 'remember').mockImplementation(async (_scope, _ctx, _id, conversation) => {
      const transcript = conversation()
      if (transcript.includes('Applied:')) {ready.resolve(transcript)}
    })
    server.pi.projects.create('Garden')
    const id = await server.session('Garden')
    await ask(server, id, task)
    await ask(server, id, '如果下午下雨呢？')
    const proposed = await current(server, id)
    expect(values(proposed).plan).toBe('游湖')
    await server.call('PUT', paths.draft(id), { draft: '尚未发出的草稿' })
    const accept = { ...baseline(proposed), action: 'accept', proposalId: proposed.proposal?.proposalId, requestId: 'ok' }
    expect((await server.call('POST', paths.answer(id), accept)).status).toBe(200)
    await ask(server, id, '收到。')
    const transcript = await ready.promise
    capture.mockRestore()
    expect(transcript).toContain('assistant: 建议下午改去茶室')
    expect(transcript).toContain('user: Applied: 下午：去茶室')
    expect(transcript).not.toMatch(privateDraft)
    expect(transcript).not.toMatch(/尚未发出|Current draft facts/)
  } finally {await server.close()}
}, 15_000)

test('an entire redraw in reply to a field edit never overwrites the explicit change; invalid suggestions stay prose', async () => {
  const base = fixture([trip, trip, proposal.replace('下午', '晚上').replace('"下午"', '"晚上"'), proposal.replace('"去茶室"', '123'), proposal.replace('⟪/view⟫', 'Replace("午餐", "吃饭")\n⟪/view⟫')])
  const server = await boot(base, { env })
  try {
    const id = await server.session()
    await ask(server, id, task)
    const initial = await current(server, id)
    const edit = { requestId: 'time', behavior: 'answerEdit', text: '不要改上午。', answerEdit: { ...baseline(initial), changes: [{ name: 'time', value: '10:30' }] } }
    const from = await server.snapshot(id)
    expect((await server.call('POST', paths.prompt(id), edit)).status).toBe(200)
    await events(server, id, from.cursor ?? '')
    const sent = await current(server, id)
    expect(sent.id).toBe(initial.id)
    expect(values(sent).time).toBe('10:30')
    expect(await read(server, id)).not.toHaveProperty('bangentView')
    for (const prompt of ['给个其他方案。', '再换一个。', '只动一处。']) {
      await ask(server, id, prompt)
      expect(await current(server, id)).toEqual(sent)
      expect(JSON.stringify(await read(server, id))).not.toMatch(privateDraft)
    }
  } finally {await server.close()}
}, 15_000)

test('Stop in the view does not expose the fragment or publish a partial program', async () => {
  const server = await boot(fixture([view], true), { env })
  try {
    const id = await server.session()
    const { seen } = await ask(server, id, task, true)
    expect(JSON.stringify(seen)).not.toMatch(/⟪|⟫|bangentView|\$place/)
    expect(await read(server, id)).toMatchObject({ stopReason: 'aborted', content: [{ text: answer }] })
  } finally {await server.close()}
}, 20_000)
