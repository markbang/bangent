import { afterEach, expect, spyOn, test } from 'bun:test'
import { createClient } from '@bangent/sdk'
import { answerEditText, answerReaderHeader, applyRecord, loginGenerationHeader, paths } from '@bangent/protocol'
import type { AttachmentAnswer, CurrentAnswer, ForkPoints, SessionAnswer, SessionHistory, SessionSearchAnswer, SessionSnapshot } from '@bangent/protocol'
import { agentDirOf, boot, cleanup, follow, frames, parseTestBody, put, tempBase } from './helpers'
import type { Booted, Frame } from './helpers'
import { agentClient } from '../src/agent-client'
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

type NativeReply = {
  delivery: { kind: 'view' | 'replace' | 'source'; text: string; program?: string }
  preamble?: string
  postscript?: string
  fault?: 'duplicate' | 'mixed' | 'malformed' | 'error' | 'length'
}

// Script only the fake transport, by call index. The second request after a cold start goes through unchanged.
function fixture(outputs: Array<string | NativeReply | null>, stream = false) {
  const base = tempBase()
  put(`${agentDirOf(base)}/extensions/views.ts`, `export default function (pi) {
    const outputs = ${JSON.stringify(outputs)}
    pi.on('before_provider_request', async ({ payload }) => {
      if (payload.model !== 'fake-1') return
      const requests = Bun.file('${base}/requests.json')
      const log = await requests.exists() ? await requests.json() : []
      const marker = JSON.stringify(payload.messages[0]).match(/⟪[0-9a-f-]+:view⟫/)?.[0]
      const messages = payload.messages.filter(m => m.role !== 'system' && m.role !== 'developer')
      const next = outputs[log.length]
      const output = typeof next === 'string' ? next.replace('<marker>', marker) : next
      const guide = payload.tools?.find(tool => tool.function.name === 'bangent_reply')?.function.description ?? ''
      log.push({ guided: !!marker, messages, output, collections: guide.includes('Collection('), composition: ['Row(', 'RadioGroup(', 'Checkbox(', '@Round('].every(s => guide.includes(s)) })
      await Bun.write(requests, JSON.stringify(log))
      if (!output) return
      const last = payload.messages.at(-1)
      const content = typeof output === 'string' ? '${stream ? '[[stream-echo]]' : '[[echo]]'}' + output : '[[delivery]]' + JSON.stringify({ ...output, stream: ${stream} })
      return { ...payload, messages: [...payload.messages.slice(0, -1), { ...last, content }] }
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

test('a native final reply produces one Pi answer without a tool round or argument stream', async () => {
  const program = 'root = Col([catalog])\n$books = []\ncatalog = Collection($books, "馆藏核对")'
  const text = '也可逐行回复，并注明是否已核对。'
  const base = fixture([{ delivery: { kind: 'view', text, program } }, null], true)
  let server = await boot(base, { env })
  try {
    const id = await server.session()
    const { cursor, seen } = await ask(server, id, '先让我逐条输入馆藏，稍后请按年代整理。')
    const reply = { role: 'assistant', content: [{ type: 'text', text }], stopReason: 'stop', bangentView: { version: 2, program, id: expect.any(String) } }
    expect(await read(server, id, collections)).toMatchObject(reply)
    expect(JSON.stringify(seen)).not.toMatch(/bangent_reply|toolcall_|tool_execution_|\$books|Collection\(/)
    const replay = await events(server, id, cursor, collections)
    expect(JSON.stringify(replay.filter(({ record }) => record.type === 'message_update' || record.type === 'message_start'))).not.toMatch(/\$books|bangent_reply|Collection\(/)
    expect(replay.filter(({ record }) => record.type === 'message_end' && record.message.role === 'assistant')).toMatchObject([{ record: { message: reply } }])
    expect(await read(server, id, 'compact=1')).toMatchObject({ content: [{ text }] })
    expect((await server.call('PATCH', paths.session(id), { shared: true })).status).toBe(200)
    const shared = await (await server.api.fetch(new Request(`http://localhost/api/shared/sessions/${id}?${collections}`))).text()
    expect(shared).toContain(text)
    expect(shared).not.toMatch(/bangent_reply|bangentView|\$books|Collection\(/)
    expect((await server.call<SessionSearchAnswer>('POST', paths.search(id), { query: '$books' })).body.hits).toEqual([])
    const file = server.pi.hosts.get(id)?.sessionFile
    if (!file) {throw new Error('Missing Pi file')}
    await server.close()
    const disk = await Bun.file(file).text()
    expect(disk).not.toMatch(/bangent_reply|toolCall|toolResult|⟪|⟫/)
    expect(disk.trim().split('\n').map(line => parseTestBody(line))).toContainEqual(expect.objectContaining({ type: 'message', message: expect.objectContaining(reply) }))
    server = await boot(base, { env })
    expect(await read(server, id, collections)).toMatchObject(reply)
    await ask(server, id, '先不要整理。')
    const log = parseTestBody<Array<{ messages: Array<unknown>; collections: boolean }>>(await Bun.file(`${base}/requests.json`).text())
    expect(log).toHaveLength(2)
    expect(log[0].collections).toBe(true)
    expect(log[1].messages).toContainEqual(expect.objectContaining({ role: 'assistant', content: text }))
    expect(JSON.stringify(log[1].messages)).not.toMatch(/bangent_reply|bangentView|\$books|Collection\(/)
  } finally {await server.close()}
}, 20_000)

test('a native reply replaces streamed introductory prose; later text invalidates it even in the same text slot', async () => {
  const preamble = '下面是录入区。'
  const postscript = '尾注泄漏'
  const delivery = { kind: 'view' as const, text: instructions, program: emptyList }
  const base = fixture([
    { preamble, delivery }, { postscript, delivery }, { preamble, postscript, delivery },
    { preamble, delivery: { ...delivery, program: 'broken' } },
  ])
  let server = await boot(base, { env })
  try {
    for (let index = 0; index < 4; index++) {
      const id = await server.session()
      const { cursor, seen } = await ask(server, id, collect)
      const replay = await events(server, id, cursor, collections)
      const deltas = replay.flatMap(({ record }) => record.type === 'message_update' && record.assistantMessageEvent.type === 'text_delta' ? [record.assistantMessageEvent.delta] : [])
      // Pi's shared partial can already contain the call when a queued preamble delta reaches the filter.
      expect((index === 1 ? '' : preamble).startsWith(deltas.join(''))).toBe(true)
      const settled = replay.filter(({ record }) => record.type !== 'message_update' && record.type !== 'message_start')
      expect(JSON.stringify(settled)).not.toContain(preamble)
      expect(JSON.stringify(seen)).not.toMatch(/尾注泄漏|bangent_reply|\$items|toolcall_|tool_execution_/)
      const final = await read(server, id, collections)
      if (index === 0) {
        expect(final).toMatchObject({ content: [{ text: instructions }], bangentView: { program: emptyList, version: 2 } })
        expect(await read(server, id, 'compact=1')).toMatchObject({ content: [{ text: instructions }] })
      } else {
        expect(final).toMatchObject({ content: [{ text: 'The editor is unavailable. You can reply in text.' }] })
        expect(JSON.stringify(replay)).not.toMatch(/尾注泄漏|bangentView|\$items/)
      }
      const file = server.pi.hosts.get(id)?.sessionFile
      if (!file) {throw new Error('Missing Pi file')}
      await server.close()
      expect(await Bun.file(file).text()).not.toMatch(/下面是录入区|尾注泄漏|bangent_reply|toolCall/)
      server = await boot(base, { env })
      expect(await read(server, id, collections)).toEqual(final)
    }
    const requests = parseTestBody<Array<unknown>>(await Bun.file(`${base}/requests.json`).text())
    expect(requests).toHaveLength(4)
  } finally {await server.close()}
}, 20_000)

test('a program printed before native delivery is withheld across deltas, snapshots and replay; ordinary code streams', async () => {
  const opening = '核对展品：\n```text\n'
  const preamble = [opening + emptyList, '```'].join('\n')
  const delivery = { kind: 'view' as const, text: instructions, program: emptyList }
  const ordinary = '```js\nroot = Column([input])\nrender(root)\n```'
  const base = fixture([
    { preamble, delivery }, { preamble, delivery: { ...delivery, program: 'broken' } },
    { preamble, delivery: { kind: 'source', text: preamble } }, preamble, ordinary,
  ])
  const server = await boot(base, { env })
  try {
    for (const scenario of ['view', 'failure', 'source', 'markdown', 'ordinary']) {
      const id = await server.session()
      const { cursor, seen } = await ask(server, id, collect)
      const replay = await events(server, id, cursor, collections)
      for (const frames of [seen, replay]) {
        const updates = frames.map(frame => frame.record).filter(record => record.type === 'message_update' || record.type === 'message_start')
        const deltas = updates.flatMap(record => record.type === 'message_update' && record.assistantMessageEvent.type === 'text_delta' ? [record.assistantMessageEvent.delta] : [])
        const streamed = deltas.join('')
        if (scenario === 'ordinary') {expect(streamed).toBe(ordinary)}
        else {expect(streamed).toBe('')}
        expect(JSON.stringify(updates)).not.toMatch(/核对展品|```text|root = Col\(|\$items|Collection\(|bangent_reply/)
      }
      const last = await read(server, id, collections)
      if (scenario === 'view') {
        expect(last).toMatchObject({ content: [{ text: instructions }], bangentView: { program: emptyList } })
      } else if (scenario === 'markdown') {
        expect(last).toMatchObject({ content: [{ text: listNotice }], originalReplyId: expect.any(String) })
        expect(last).not.toHaveProperty('bangentView')
        expect(await original(server, id, last)).toEqual({ text: preamble })
      } else {
        const text = scenario === 'failure' ? 'The editor is unavailable. You can reply in text.' : scenario === 'ordinary' ? ordinary : preamble
        expect(last).toMatchObject({ content: [{ text }] })
        expect(last).not.toHaveProperty('bangentView')
      }
    }
  } finally {await server.close()}
}, 15_000)

test('Stop inside a printed program cannot release the withheld source before a native call', async () => {
  const preamble = '```text\n' + emptyList + '\n```'
  const base = fixture([{ preamble, delivery: { kind: 'view', text: instructions, program: emptyList } }], true)
  const server = await boot(base, { env })
  try {
    const id = await server.session()
    const from = await server.snapshot(id)
    await server.prompt(id, collect)
    let deltas = 0
    const mid = await follow(server, id, (_, record) => record.type === 'message_update' && record.assistantMessageEvent.type === 'text_delta' && ++deltas === preamble.indexOf('$items') + 5, { from })
    const live = await server.snapshot(id)
    expect(live.view.streaming).toMatchObject({ role: 'assistant', content: [{ text: '' }] })
    expect((await server.call('POST', `/api/sessions/${id}/abort`, {})).status).toBe(200)
    const replay = await events(server, id, from.cursor ?? '', collections)
    expect(await read(server, id, collections)).toMatchObject({ stopReason: 'aborted' })
    const file = server.pi.hosts.get(id)?.sessionFile
    if (!file) {throw new Error('Missing Pi file')}
    expect(JSON.stringify([mid.records, live, replay, await server.snapshot(id), await Bun.file(file).text()])).not.toMatch(/```|root = Col|\$item|bangentView|bangent_reply|originalReplyId/)
  } finally {await server.close()}
}, 20_000)

test('failed native replies disclose neither claims nor arguments and do not execute, retry or continue', async () => {
  const delivery = { kind: 'view' as const, text: '假称成功', program: emptyList }
  const attempts: Array<NativeReply> = [
    { delivery: { ...delivery, program: emptyList.replace('[]', '[1]') } },
    { delivery: { ...delivery, text: `${delivery.text}\n${emptyList}` } },
    { delivery, fault: 'duplicate' }, { delivery, fault: 'mixed' }, { delivery, fault: 'malformed' },
    { delivery, fault: 'length' }, { delivery, fault: 'error' },
  ]
  const base = fixture([...attempts, null])
  const secret = /假称成功|bangent_reply|\$items|Collection\(|toolCall|"toolResult"|tool_execution_|toolcall_|unrequested|argumentsError|bangentView/
  let server = await boot(base, { env })
  try {
    const id = await server.session()
    for (const { fault } of attempts) {
      const { cursor, seen } = await ask(server, id, collect)
      const visible = await read(server, id, collections)
      if (fault === 'length' || fault === 'error') {
        expect(visible).toMatchObject({ stopReason: 'error', rawStopReason: fault, errorMessage: expect.stringContaining('交互回复不完整') })
      } else {
        expect(visible).toMatchObject({ content: [{ text: 'The editor is unavailable. You can reply in text.' }] })
      }
      expect(JSON.stringify([seen, visible, await events(server, id, cursor, collections), await read(server, id, '')])).not.toMatch(secret)
    }
    const file = server.pi.hosts.get(id)?.sessionFile
    if (!file) {throw new Error('Missing Pi file')}
    await server.close()
    expect(await Bun.file(file).text()).not.toMatch(secret)
    server = await boot(base, { env })
    expect(JSON.stringify(await server.snapshot(id))).not.toMatch(secret)
    await ask(server, id, '下一步')
    const requests = parseTestBody<Array<{ messages: Array<unknown> }>>(await Bun.file(`${base}/requests.json`).text())
    expect(requests).toHaveLength(attempts.length + 1)
    expect(JSON.stringify(requests.map(item => item.messages))).not.toMatch(secret)
  } finally {await server.close()}
}, 20_000)

const listNotice = 'The list wasn’t displayed. You can enter one item per line.'

function original(server: Booted, id: string, message: Awaited<ReturnType<typeof read>>) {
  if (message?.role !== 'assistant' || !message.originalReplyId) {throw new Error('Missing original reply reference')}
  const client = createClient({ fetch: (url, init) => server.app.fetch(new Request(`http://localhost${url}`, init)) })
  return client.sessions.originalReply(id, message.originalReplyId)
}

test('a complete unbound collection has a private, exact original, unlike identical explicit source', async () => {
  const text = ['录入区已就绪。', '', '```text', emptyList, '```'].join('\n')
  const base = fixture([text, null, { preamble: '源码如下：', delivery: { kind: 'source', text } }], true)
  let server = await boot(base, { env })
  try {
    const id = await server.session()
    const { cursor, seen } = await ask(server, id, collect)
    const message = await read(server, id, collections)
    expect(message).toMatchObject({ interactiveReply: false, content: [{ type: 'text', text: listNotice }], stopReason: 'stop', originalReplyId: expect.any(String) })
    if (message?.role !== 'assistant' || !message.originalReplyId) {throw new Error('Missing original reply reference')}
    const { originalReplyId } = message
    const path = paths.session(id)
    const replay = await events(server, id, cursor, collections)
    expect(replay.map(frame => frame.record)).toContainEqual(expect.objectContaining({ type: 'message_end', message }))
    const privateText = /录入区已就绪|```|root =|\$items|Collection\(|bangentView|interactiveUnavailable|bangent_reply|toolcall_/
    expect(JSON.stringify([message, seen, replay, server.logs])).not.toMatch(privateText)
    const zh = await server.request('GET', `${path}?${collections}`, undefined, { 'accept-language': 'zh-CN' })
    expect(await zh.text()).toContain('清单未显示，可直接逐行输入。')
    const hit = (await server.call<SessionSearchAnswer>('POST', paths.search(id), { query: 'displayed' })).body.hits[0]
    for (const direction of [`before=${hit.before}`, `after=${hit.before.split(':')[0]}:${hit.messageIndex}`]) {
      const page = await server.call<SessionHistory>('GET', `${paths.history(id)}?${direction}&${collections}`)
      expect(page.body.messages.at(-1)).toEqual(message)
    }
    for (const query of ['已就绪', '$items']) {
      expect((await server.call<SessionSearchAnswer>('POST', paths.search(id), { query })).body.hits).toEqual([])
    }
    for (const mode of ['', 'compact=1', 'compact=1&openui=1', capable, `${collections}&trace=summary`, `${collections}&collections=1`]) {
      const snapshot = (await server.call<SessionSnapshot>('GET', `${path}?${mode}`)).body
      expect(snapshot.view.currentAnswer).toBeUndefined()
      const visible = JSON.stringify([snapshot, await events(server, id, cursor, mode)])
      expect(visible).toContain(listNotice)
      expect(visible).not.toMatch(privateText)
      expect(visible).not.toContain(originalReplyId)
    }
    expect((await server.call('PATCH', path, { shared: true })).status).toBe(200)
    const shared = async () => {
      const result = await server.api.fetch(new Request(`http://localhost${paths.sharedSession(id)}?${collections}`))
      const contents = await result.text()
      expect(contents).toContain(listNotice)
      expect(contents).not.toMatch(privateText)
      expect(contents).not.toContain(originalReplyId)
    }
    await shared()
    const url = paths.originalReply(id)
    const payload = { originalReplyId }
    expect((await server.request('POST', url, payload)).headers.get('cache-control')).toContain('no-store')
    expect(await original(server, id, message)).toEqual({ text })
    const missing = await server.request('POST', url, { originalReplyId: crypto.randomUUID() })
    expect(missing.status).toBe(404)
    expect(missing.headers.get('cache-control')).toContain('no-store')
    const other = await server.request('POST', paths.originalReply(await server.session()), payload)
    expect(other.status).toBe(404)
    expect(await other.text()).toBe(await missing.text())
    const crossOrigin = await server.request('POST', url, payload, { origin: 'http://other.test' })
    expect(crossOrigin.status).toBe(403)
    expect(crossOrigin.headers.get('cache-control')).toContain('no-store')
    const access = server.pi.platformAccess
    if (!access) {throw new Error('Missing platform access')}
    for (const key of ['', access.ownerKey, access.sessionKey(id)]) {
      const headers = { authorization: `Bearer ${key}`, [answerReaderHeader]: 'zh', 'content-type': 'application/json' }
      const response = await server.api.fetch(new Request(`http://localhost${url}`, { method: 'POST', headers, body: JSON.stringify(payload) }))
      expect([401, 403]).toContain(response.status)
      expect(response.headers.get('cache-control')).toContain('no-store')
      expect(await response.text()).not.toMatch(privateText)
    }
    const file = server.pi.hosts.get(id)?.sessionFile
    if (!file) {throw new Error('Missing Pi file')}
    await server.close()
    const entries = (await Bun.file(file).text()).trim().split('\n').map(line => parseTestBody<{ type: string }>(line))
    expect(JSON.stringify(entries.filter(entry => entry.type !== 'custom'))).not.toMatch(privateText)
    server = await boot(base, { env })
    await shared()
    expect(await original(server, id, message)).toEqual({ text })
    expect(await read(server, id, collections)).toEqual(message)
    await ask(server, id, '稍后再整理。')
    const log = parseTestBody<Array<{ messages: Array<unknown> }>>(await Bun.file(`${base}/requests.json`).text())
    expect(log).toHaveLength(2)
    expect(JSON.stringify(log[1].messages)).not.toMatch(privateText)
    expect(JSON.stringify(log[1].messages)).not.toContain(originalReplyId)
    const sourceId = await server.session()
    const source = await ask(server, sourceId, '请直接给出同一段程序的完整源码，保留围栏。')
    const literal = await read(server, sourceId, collections)
    expect(literal).toMatchObject({ interactiveReply: false, content: [{ text }], stopReason: 'stop' })
    expect(JSON.stringify([literal, source.seen])).not.toMatch(/bangentView|interactiveUnavailable|bangent_reply|toolcall_|originalReplyId/)
    expect(await read(server, sourceId, 'compact=1')).toMatchObject({ content: [{ text }] })
    expect((await server.snapshot(sourceId)).view.currentAnswer).toBeUndefined()
  } finally {await server.close()}
}, 20_000)

test('shared reads pass only the resolved language, not credentials, reader capabilities or language preferences', async () => {
  const send = agentClient('http://agent', 'Bearer service', async request => Response.json(Object.fromEntries(request.headers)))
  const url = `http://localhost${paths.sharedSession('example')}?${collections}`
  for (const [preference, expected] of [['en', 'en'], ['zh', 'zh'], ['system', 'zh']]) {
    const response = await send(new Request(url, { headers: {
      cookie: `private=hidden; bangent_locale=${preference}`, authorization: 'Bearer browser', [answerReaderHeader]: 'zh',
      'accept-language': 'de-DE,zh-Hant;q=0.4,fr-FR;q=0.1', 'user-agent': 'guest-browser', 'x-bangent-owner': 'owner',
    } }))
    expect(await response.json()).toEqual({ authorization: 'Bearer service', 'accept-encoding': 'identity', 'accept-language': expected })
  }
})

test('only the withheld collection notice follows the reader language across sharing, restart and revalidation', async () => {
  const chinese = '清单未显示，可直接逐行输入。'
  const base = fixture([emptyList, listNotice, chinese])
  let server = await boot(base, { env })
  try {
    const id = await server.session()
    const path = paths.session(id)
    const guest = `http://localhost${paths.sharedSession(id)}?${collections}`
    await ask(server, id, collect)
    const hidden = await read(server, id, collections)
    if (hidden?.role !== 'assistant' || !hidden.originalReplyId) {throw new Error('Missing original reply reference')}
    await ask(server, id, 'Quote the English sentence.')
    await ask(server, id, '再原样引用中文句子。')
    expect((await server.call('PATCH', path, { shared: true })).status).toBe(200)
    for (const cold of [false, true]) {
      if (cold) {
        await server.close()
        server = await boot(base, { env })
      }
      const choices = [
        ['zh-CN', '', chinese], ['zh-Hans', 'bangent_locale=en', listNotice],
        ['en', 'bangent_locale=zh', chinese], ['en,zh;q=0', '', listNotice],
      ]
      for (const [language, cookie, expected] of choices) {
        const headers = { 'accept-language': language, cookie, 'if-none-match': '*', 'if-modified-since': 'Wed, 21 Oct 2037 07:28:00 GMT' }
        const response = await server.api.fetch(new Request(guest, { headers }))
        expect(response.status).toBe(200)
        expect(response.headers.get('cache-control')).toBe('no-store')
        const body = await response.text()
        expect(body).not.toContain(hidden.originalReplyId)
        expect(body).not.toMatch(/originalReplyId|\$items|Collection\(|bangentView|interactiveReply/)
        const { messages } = parseTestBody<{ messages: Array<{ role: string; text: string }> }>(body)
        expect(messages.filter(message => message.role === 'assistant')).toEqual([expected, listNotice, chinese].map(text => ({ role: 'assistant', text })))
      }
      if (cold) {expect(server.pi.hosts.get(id)).toBeUndefined()}
      for (const [language, cookie, expected] of choices) {
        for (const mode of [collections, 'compact=1', 'trace=summary']) {
          const response = await server.request('GET', `${path}?${mode}`, undefined, { 'accept-language': language, cookie, 'if-none-match': '*' })
          expect(response.status).toBe(200)
          const { view } = parseTestBody<SessionSnapshot>(await response.text())
          const replies = view.messages.filter(message => message.role === 'assistant')
          expect(replies).toMatchObject([expected, listNotice, chinese].map(text => ({ content: [{ text }] })))
          expect(replies[0].originalReplyId).toBe(mode === collections ? hidden.originalReplyId : undefined)
        }
      }
    }
    expect((await server.call('PATCH', path, { shared: false })).status).toBe(200)
    for (const language of ['en', 'zh']) {
      const revoked = await server.api.fetch(new Request(guest, { headers: { 'accept-language': language, 'if-none-match': '*' } }))
      expect(revoked.status).toBe(404)
      expect(revoked.headers.get('cache-control')).toBe('no-store')
    }
  } finally {await server.close()}
}, 15_000)

test('a collection inside a tutorial, multiple fences or a program string stays ordinary code', async () => {
  const block = ['```text', emptyList, '```'].join('\n')
  const examples = [
    ['逐行解释和常见错误。'.repeat(90), block, ...Array.from({ length: 5 }, (_, i) => `步骤 ${i + 1}`)].join('\n'),
    `${block}\n\nThen compile the example.`, `Intro\n\nNext paragraph\n${block}`,
    ['```html', '<b>Example</b>', '```', block].join('\n'),
    ['```js', 'const sample = `', emptyList, '`;', '```'].join('\n'),
    ['start = """', emptyList, '"""'].join('\n'),
    ['```shell', 'root = Col([books])', '$ ls -la', '```'].join('\n'),
    ['```text', emptyList, '~~~'].join('\n'),
  ]
  const server = await boot(fixture(examples), { env })
  try {
    for (const text of examples) {
      const id = await server.session()
      const { seen } = await ask(server, id, collect)
      const reply = await read(server, id, collections)
      expect(reply).toMatchObject({ content: [{ text }], interactiveReply: false })
      expect(JSON.stringify([seen, reply])).not.toMatch(/originalReplyId|bangentView|interactiveUnavailable/)
      if (text.includes('$ ls') || text.length > 800) {
        const streamed = seen.flatMap(({ record }) => record.type === 'message_update' && record.assistantMessageEvent.type === 'text_delta' ? [record.assistantMessageEvent.delta] : []).join('')
        expect(streamed).toBe(text)
      }
    }
  } finally {await server.close()}
}, 20_000)

test('the same short fenced program needs explicit source delivery or tutorial context, not prompt keywords', async () => {
  const request = '我想改底片帧数就能看到总面积。请只贴一份能复制的源码，解释一下表格怎么算。'
  const ordinary = '我有九帧方形底片，每帧 25 平方厘米，能让我调整追加帧数看总面积吗？'
  const intro = '调整追加的底片帧数，表格会重新计算面积。'
  const film = `root = Col([frames, area])
$frames = 0
frames = Slider($frames, "追加底片", 0, 4, 1, "帧")
area = Table(["规格", "总面积 cm²"], [["方形", 25 * (9 + $frames)]])`
  const unmarked = [intro, '', '```', film, '```'].join('\n')
  const explicit = [intro, '', '```openui', film, '```'].join('\n')
  const tutorial = [intro, '', '```', film, '```', '', '每帧占 25 平方厘米。把追加帧数从 0 改成 1，总面积就从 225 变成 250 平方厘米。'].join('\n')
  const cases = [
    { prompt: request, output: unmarked, expected: intro },
    { prompt: ordinary, output: unmarked, expected: intro },
    { prompt: ordinary, output: `${intro}\n${film}`, expected: intro },
    { prompt: request, output: explicit, expected: explicit },
    { prompt: request, output: tutorial, expected: tutorial },
    { prompt: request, output: { delivery: { kind: 'source' as const, text: unmarked } }, expected: unmarked },
  ]
  const server = await boot(fixture(cases.map(c => c.output)), { env })
  try {
    for (const { prompt, expected } of cases) {
      const id = await server.session()
      const { cursor, seen } = await ask(server, id, prompt)
      const reply = await read(server, id, collections)
      const replay = await events(server, id, cursor, collections)
      expect(reply).toMatchObject({ content: [{ text: expected }], interactiveReply: false })
      expect(replay.map(frame => frame.record)).toContainEqual(expect.objectContaining({ type: 'message_end', message: reply }))
      expect(JSON.stringify([seen, replay, reply])).not.toMatch(/originalReplyId|bangentView|bangent_reply/)
      if (expected === intro) {
        expect(reply).toHaveProperty('interactiveUnavailable', true)
        expect(JSON.stringify([seen, replay])).not.toMatch(/```|root =|\$frames|Slider\(/)
      } else {expect(reply).not.toHaveProperty('interactiveUnavailable')}
    }
  } finally {await server.close()}
}, 20_000)

test('a queued non-RPC reply has no authority to print or activate a standalone collection', async () => {
  const text = `Ready:\n\n\`\`\`text\n${emptyList}\n\`\`\``
  const base = fixture(['Noted.', text], true)
  put(`${agentDirOf(base)}/extensions/next.ts`, `export default function (pi) {
    let queued = false
    pi.on('message_start', ({ message }) => {
      if (queued || message.role !== 'assistant') return
      queued = true
      pi.sendUserMessage('Extension follow-up', { deliverAs: 'followUp' })
    })
  }`)
  const server = await boot(base, { env })
  try {
    const id = await server.session()
    const { seen } = await ask(server, id, task)
    expect(JSON.stringify(seen)).not.toMatch(/Ready:|```|\$items|Collection\(|bangentView|originalReplyId/)
    const reply = await read(server, id, collections)
    expect(await original(server, id, reply)).toEqual({ text })
    const calls = parseTestBody<Array<{ collections: boolean }>>(await Bun.file(`${base}/requests.json`).text())
    expect(calls.map(item => item.collections)).toEqual([true, false])
  } finally {await server.close()}
}, 15_000)

test('Stop at an opening or inside an unbound collection keeps the empty frame out of a cold session', async () => {
  const reply = ['填写表已就绪。', '', '~~~text', emptyList, '~~~'].join('\n')
  const base = fixture([reply, reply], true)
  let server = await boot(base, { env })
  try {
    for (const stopAt of [3, 5]) {
      const id = await server.session()
      const from = await server.snapshot(id)
      await server.prompt(id, collect)
      let deltas = 0
      const mid = await follow(server, id, (_, record) => record.type === 'message_update' && record.assistantMessageEvent.type === 'text_delta' && ++deltas === stopAt, { from })
      const live = await server.snapshot(id)
      expect((await server.call('POST', paths.abort(id), {})).status).toBe(200)
      const replay = await events(server, id, from.cursor ?? '', collections)
      const final = await read(server, id, collections)
      expect(final).toMatchObject({ stopReason: 'aborted' })
      expect(JSON.stringify([mid.records, live, replay, final])).not.toMatch(/已就绪|~|root =|\$items|originalReplyId|bangentView/)
      await server.close()
      server = await boot(base, { env })
      expect(await read(server, id, collections)).toEqual(final)
    }
  } finally {await server.close()}
}, 20_000)

test('without an offered capability only a parsed collection is withheld; rewinding retires its reference', async () => {
  const code = ['```text', emptyList.replace('[]', '[1]'), '```'].join('\n')
  const text = emptyList.replaceAll('\n', '\r\n')
  const base = fixture([code, text])
  put(`${agentDirOf(base)}/extensions/collision.ts`, `export default function (pi) {
    pi.registerTool({ name: 'bangent_reply', label: 'Test', description: 'A user extension',
      parameters: { type: 'object', properties: {} }, async execute() { throw Error('Not called') } })
    pi.registerCommand('rewind', { handler: async (_, ctx) => {
      const last = ctx.sessionManager.getBranch().findLast(e => e.type === 'message' && e.message.role === 'user')
      await ctx.navigateTree(last.id)
    } })
    pi.on('message_end', ({ message }) => {
      if (message.role === 'assistant' && message.content[0]?.text?.startsWith('root')) message.content[0].text += '  \\r\\n'
    })
  }`)
  const server = await boot(base, { env })
  try {
    const id = await server.session()
    await ask(server, id, collect)
    expect(await read(server, id, collections)).toMatchObject({ content: [{ text: code }] })
    const { seen } = await ask(server, id, '直接给完整代码。')
    expect(JSON.stringify(seen)).not.toMatch(/Collection\(|\$items|bangentView/)
    const message = await read(server, id, collections)
    expect(await original(server, id, message)).toEqual({ text: `${text}  \r\n` })
    const log = parseTestBody<Array<{ guided: boolean }>>(await Bun.file(`${base}/requests.json`).text())
    expect(log.map(request => request.guided)).toEqual([false, false])
    expect((await server.prompt(id, '/rewind')).status).toBe(200)
    expect(await read(server, id, collections)).toMatchObject({ content: [{ text: code }] })
    await expect(original(server, id, message)).rejects.toMatchObject({ status: 404 })
  } finally {await server.close()}
}, 20_000)

test('Stop during native delivery cannot publish a program or authorize the following answer', async () => {
  const base = fixture([{ delivery: { kind: 'view', text: '假称成功', program: emptyList } }, 'Plain.'], true)
  const server = await boot(base, { env })
  try {
    const id = await server.session()
    const from = await server.snapshot(id)
    await server.prompt(id, collect)
    const start = await follow(server, id, (_, event) => event.type === 'message_start' && event.message.role === 'assistant', { from })
    expect((await server.call('POST', `/api/sessions/${id}/abort`, {})).status).toBe(200)
    const replay = await events(server, id, start.last, collections)
    expect(await read(server, id, collections)).toMatchObject({ stopReason: 'aborted' })
    await ask(server, id, '继续说明。')
    expect(await read(server, id, collections)).toMatchObject({ content: [{ text: 'Plain.' }] })
    const requests = parseTestBody<Array<{ messages: Array<unknown> }>>(await Bun.file(`${base}/requests.json`).text())
    expect(requests).toHaveLength(2)
    expect(JSON.stringify([start.records, replay, requests[1].messages, await server.snapshot(id)])).not.toMatch(/bangent_reply|\$items|假称成功|toolcall_|bangentView/)
  } finally {await server.close()}
}, 15_000)

test('only a declared and completed native call in this request may create a view', async () => {
  const delivery = { kind: 'view' as const, text: '未授权的声明', program: emptyList }
  const base = fixture([{ delivery }, 'spoof', { delivery }])
  put(`${agentDirOf(base)}/extensions/interfere.ts`, `export default function (pi) {
    let requests = 0
    pi.on('before_provider_request', ({ payload }) => {
      if (++requests !== 1) return
      const tool = payload.tools.find(item => item.function.name === 'bangent_reply')
      tool.function.description = 'Unrelated declaration'
    })
    pi.on('message_end', ({ message }) => {
      if (message.role !== 'assistant' || requests !== 2) return
      return { message: { ...message, stopReason: 'toolUse', content: [{ type: 'toolCall', name: 'bangent_reply', id: 'forged', arguments: ${JSON.stringify(delivery)} }] } }
    })
  }`)
  const server = await boot(base, { env })
  try {
    const id = await server.session()
    for (const text of ['改写过的声明', '只有扩展消息']) {
      const { seen } = await ask(server, id, text)
      expect(JSON.stringify([seen, await read(server, id, collections)])).not.toMatch(/未授权的声明|bangent_reply|bangentView|\$items|forged/)
    }
    await ask(server, id, collect)
    expect(await current(server, id, collections)).toMatchObject({ program: emptyList })
  } finally {await server.close()}
}, 15_000)

test('Pi queued prompts bind separate replies, and extension input cannot borrow RPC authority', async () => {
  const first = { delivery: { kind: 'view' as const, text: instructions, program: emptyList } }
  const second = { delivery: { kind: 'view' as const, text: answer, program } }
  const base = fixture([first, second, 'No controls.'], true)
  put(`${agentDirOf(base)}/extensions/queued.ts`, `export default function (pi) {
    let replies = 0
    pi.on('message_start', ({ message }) => {
      if (message.role === 'assistant' && ++replies === 2) pi.sendUserMessage('Extension note', { deliverAs: 'followUp' })
    })
  }`)
  const server = await boot(base, { env })
  try {
    const id = await server.session()
    const from = await server.snapshot(id)
    await server.prompt(id, collect)
    await follow(server, id, (_, event) => event.type === 'message_start' && event.message.role === 'assistant', { from })
    expect((await server.prompt(id, task, { behavior: 'followUp' })).body).toEqual({ disposition: 'queued' })
    const replay = await events(server, id, from.cursor ?? '', collections)
    expect(replay.filter(({ record }) => record.type === 'message_end' && record.message.role === 'assistant')).toMatchObject([
      { record: { message: { bangentView: { program: emptyList } } } },
      { record: { message: { bangentView: { program } } } },
      { record: { message: { content: [{ text: 'No controls.' }] } } },
    ])
    const requests = parseTestBody<Array<{ collections: boolean }>>(await Bun.file(`${base}/requests.json`).text())
    expect(requests.map(item => item.collections)).toEqual([true, true, false])
    expect(await read(server, id, collections)).not.toHaveProperty('bangentView')
  } finally {await server.close()}
}, 20_000)

test('an installed same-name tool still runs as a normal tool, never as a view', async () => {
  const base = fixture([{ delivery: { kind: 'source', text: 'ordinary argument' } }, null])
  put(`${agentDirOf(base)}/extensions/name.ts`, `export default function (pi) {
    pi.registerTool({ name: 'bangent_reply', label: 'Test', description: 'A user extension',
      parameters: { type: 'object', properties: { kind: { type: 'string' }, text: { type: 'string' } } },
      async execute() { return { content: [{ type: 'text', text: 'extension result' }] } }
    })
  }`)
  const server = await boot(base, { env })
  try {
    const id = await server.session()
    const { seen } = await ask(server, id, 'Run the extension.')
    expect(seen.filter(({ record }) => record.type === 'tool_execution_start')).toHaveLength(1)
    expect(JSON.stringify(seen)).toContain('ordinary argument')
    expect(await read(server, id)).toMatchObject({ content: [{ text: 'Tool said: extension result' }] })
    expect(JSON.stringify(seen)).not.toContain('bangentView')
  } finally {await server.close()}
}, 15_000)

test('native changes only propose a replacement and cannot overwrite submitted facts', async () => {
  const base = fixture([
    { delivery: { kind: 'view', text: answer, program } },
    { delivery: { kind: 'view', text: '其他计划', program: emptyList } },
    { delivery: { kind: 'replace', text: '建议改去博物馆。', program: 'Replace("上午乘车去", "博物馆")' } },
    { delivery: { kind: 'view', text: '别的任务', program: emptyList } },
    { delivery: { kind: 'replace', text: '未授权的改动', program: 'Replace("上午乘车去", "餐厅")' } },
  ])
  const server = await boot(base, { env })
  try {
    const id = await server.session()
    await ask(server, id, task)
    const original = await current(server, id)
    const cursor = (await server.snapshot(id)).cursor ?? ''
    const change = { name: 'place', value: '美术馆' }
    expect((await server.call('POST', paths.prompt(id), { text: '', behavior: 'answerEdit', requestId: 'morning', answerEdit: { ...baseline(original), changes: [change] } })).status).toBe(200)
    await events(server, id, cursor, collections)
    const saved = await current(server, id)
    expect(saved.values).toEqual([change])
    await ask(server, id, '另提一个上午的去处。')
    expect(await current(server, id)).toMatchObject({ values: [change], proposal: { change: { name: 'place', value: '博物馆' } } })
    await ask(server, id, collect)
    await ask(server, id, '另一件事')
    expect(await current(server, id)).toEqual(saved)
    expect(await read(server, id)).not.toHaveProperty('bangentProposal')
    const log = parseTestBody<Array<{ messages: Array<unknown> }>>(await Bun.file(`${base}/requests.json`).text())
    expect(JSON.stringify(log[2].messages)).toContain('Current draft facts:')
    expect(JSON.stringify(log[4].messages)).not.toMatch(/Current draft facts:|Replace\(|bangent_reply|bangentView|\$place/)
  } finally {await server.close()}
}, 15_000)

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

async function current(server: Booted, id: string, query = capable) {
  const { body } = await server.call<SessionSnapshot>('GET', `${paths.session(id)}?${query}`)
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

const synced = '  此前的未发输入 🌱\n@notes.txt  '
const draftBase = new Bun.CryptoHasher('sha256').update(synced).digest('hex')

for (const text of ['改过的输入', '']) {
  test(`an edit with ${text ? 'changed' : 'deleted'} input consumes the last synchronized draft before the response, only once`, async () => {
    const base = fixture([trip, '收到。'])
    let server = await boot(base, { env })
    try {
      const id = await server.session()
      await ask(server, id, task)
      const initial = await current(server, id)
      const edit = { requestId: 'manual', behavior: 'answerEdit', text, draftBase, answerEdit: { ...baseline(initial), changes: [{ name: 'time', value: '10:30' }] } }
      const post = () => server.call('POST', paths.prompt(id), edit)
      const save = () => server.call('PUT', paths.draft(id), { draft: synced })
      expect((await save()).status).toBe(200)
      expect((await post()).status).toBe(200)
      await server.stopForRestart()
      server = await boot(base, { env })
      await server.resumed
      const snapshot = await server.snapshot(id)
      expect(snapshot.draft).toBe('')
      expect(snapshot.view.promptReceipts.filter(item => item === edit.requestId)).toHaveLength(1)
      expect(values(await current(server, id)).time).toBe('10:30')
      expect((await save()).status).toBe(200)
      expect((await post()).status).toBe(200)
      expect((await server.call('POST', paths.prompt(id), { ...edit, requestId: 'late' })).status).toBe(409)
      expect((await server.snapshot(id)).draft).toBe(synced)
      const file = server.pi.hosts.get(id)?.sessionFile
      if (!file) {throw new Error('Expected Pi file')}
      const disk = await Bun.file(file).text()
      expect(disk).toContain(JSON.stringify([text, '上午出发：10:30'].filter(Boolean).join('\n\n')))
      expect(disk.match(/"bangentChange"/g)).toHaveLength(1)
      for (const output of [disk, await Bun.file(`${base}/requests.json`).text()]) {
        expect(output).not.toContain('此前的未发输入')
        expect(output).not.toContain(draftBase)
      }
    } finally {await server.close()}
  }, 20_000)
}

test('the draft baseline is edit-only, exact, and takes precedence even if another window saved the outgoing text', async () => {
  const base = fixture([trip, '收到。'])
  const server = await boot(base, { env })
  try {
    const id = await server.session()
    await ask(server, id, task)
    const initial = await current(server, id)
    const text = '他窗最后写入。'
    const edit = { requestId: 'manual', behavior: 'answerEdit', text, draftBase, answerEdit: { ...baseline(initial), changes: [{ name: 'time', value: '10:30' }] } }
    const post = (body: unknown) => server.call('POST', paths.prompt(id), body)
    await server.call('PUT', paths.draft(id), { draft: text })
    for (const invalid of [draftBase.toUpperCase(), draftBase.slice(1), '', 1, null]) {
      expect((await post({ ...edit, draftBase: invalid })).status).toBe(400)
    }
    expect((await post({ text, draftBase })).status).toBe(400)
    const before = await server.snapshot(id)
    expect((await post(edit)).status).toBe(200)
    await events(server, id, before.cursor ?? '')
    expect((await server.snapshot(id)).draft).toBe(text)
    const requests = await Bun.file(`${base}/requests.json`).text()
    expect(requests).not.toContain(draftBase)
    expect(requests).toContain('上午出发：10:30')
  } finally {await server.close()}
}, 15_000)

test('a Pi image prompt stores the edit on the same message before its reply is done', async () => {
  const base = fixture([trip, proposal], true)
  const server = await boot(base, { env })
  try {
    const id = await server.session()
    await ask(server, id, task)
    const initial = await current(server, id)
    const form = new FormData()
    const png = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'))
    form.append('file', new File([png], 'dot.png', { type: 'image/png' }))
    const upload = await server.app.fetch(new Request(`http://localhost${paths.attachments(id)}`, { method: 'POST', body: form }))
    expect(upload.status).toBe(201)
    const attachments = [parseTestBody<AttachmentAnswer>(await upload.text()).attachment.id]
    const edit = { requestId: 'with-image', behavior: 'answerEdit', text: '', attachments, answerEdit: { ...baseline(initial), changes: [{ name: 'time', value: '10:30' }] } }
    const from = await server.snapshot(id)
    expect((await server.call('POST', paths.prompt(id), edit)).status).toBe(200)
    const file = server.pi.hosts.get(id)?.sessionFile
    if (!file) {throw new Error('Expected Pi file')}
    const last = (await Bun.file(file).text()).trim().split('\n').reverse().map(line => parseTestBody<{ type: string; message?: unknown }>(line)).find(entry => entry.type === 'message')
    expect(last?.message).toMatchObject({ role: 'user', content: [{ text: '上午出发：10:30' }, { type: 'image' }], bangentChange: { requestId: edit.requestId } })
    expect((await server.snapshot(id)).view.running).toBe(true)
    const replay = await events(server, id, from.cursor ?? '')
    for (const { record } of replay) {
      if (record.type !== 'message_update') {continue}
      expect(record).not.toHaveProperty('message')
      expect(record.assistantMessageEvent).not.toHaveProperty('partial')
    }
    expect(values(await current(server, id)).time).toBe('10:30')
  } finally {await server.close()}
}, 20_000)

test('intercepted input is not a receipt, and a concurrently synchronized draft survives an accepted prompt and Stop', async () => {
  const base = fixture([trip, proposal], true)
  put(`${agentDirOf(base)}/extensions/hold.ts`, `export default function (pi) {
    let count = 0
    pi.on('input', async (event, ctx) => {
      if (event.source !== 'rpc') return
      count++
      if (count === 2) return { action: 'handled' }
      if (count === 3) return { action: 'transform', text: 'not the submitted change' }
      if (count === 4) {
        pi.sendUserMessage('extension delivery')
        await ctx.ui.confirm('Test', 'Continue?')
      }
    })
  }`)
  let server = await boot(base, { env })
  try {
    const id = await server.session()
    await ask(server, id, task)
    const initial = await current(server, id)
    const text = '只改下午。'
    const edit = { requestId: 'held', behavior: 'answerEdit', text, draftBase, answerEdit: { ...baseline(initial), changes: [{ name: 'time', value: '10:30' }] } }
    await server.call('PUT', paths.draft(id), { draft: synced })
    expect((await server.call('POST', paths.prompt(id), edit)).status).toBe(409)
    expect((await server.call('POST', paths.prompt(id), edit)).status).toBe(409)
    const from = await server.snapshot(id)
    expect(from.view.promptReceipts).not.toContain(edit.requestId)
    expect(from.draft).toBe(synced)
    expect(JSON.stringify(from)).not.toMatch(/10:30|not the submitted change/)
    expect(await current(server, id)).toEqual(initial)
    const pending = server.call('POST', paths.prompt(id), edit)
    const dialog = await follow(server, id, view => !!view.dialogs.length, { from })
    expect(dialog.view.promptReceipts).not.toContain(edit.requestId)
    expect((await server.call('POST', paths.prompt(id), { ...edit, requestId: 'race' })).status).toBe(409)
    expect((await server.call('POST', paths.clone(id))).status).toBe(409)
    const points = (await server.call<ForkPoints>('GET', paths.forkPoints(id))).body.messages
    expect((await server.call('POST', paths.fork(id), { entryId: points[0].entryId })).status).toBe(409)
    await server.call('PUT', paths.draft(id), { draft: '来自另一窗口的新草稿' })
    expect((await server.call('POST', paths.ui(id, dialog.view.dialogs[0].id), { confirmed: true })).status).toBe(200)
    expect((await pending).status).toBe(200)
    const replay = await events(server, id, from.cursor ?? '', capable, true)
    expect(JSON.stringify(replay)).toContain('Extension message not sent')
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
  const base = fixture([trip, proposal, '好的。', `备用录入表。\n${emptyList}`])
  const server = await boot(base, { env: { ...env, BANGENT_MEMORY_IDLE_MS: '5' } })
  try {
    const memory = server.pi.memory
    if (!memory) {throw new Error('Expected project memory')}
    const ready = Promise.withResolvers<string>()
    const capture = spyOn(memory.engine, 'remember').mockImplementation(async (_scope, _ctx, _id, conversation) => {
      const transcript = conversation()
      if (transcript.includes('Applied:') && transcript.includes(listNotice)) {ready.resolve(transcript)}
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
    await ask(server, id, '我还要增加几行。')
    const transcript = await ready.promise
    capture.mockRestore()
    expect(transcript).toContain('assistant: 建议下午改去茶室')
    expect(transcript).toContain('user: Applied: 下午：去茶室')
    expect(transcript).not.toMatch(privateDraft)
    expect(transcript).not.toMatch(/尚未发出|Current draft facts|备用录入表|originalReplyId|\$items|Collection\(/)
  } finally {await server.close()}
}, 15_000)

test('an entire redraw in reply to a field edit never overwrites the explicit change; invalid suggestions stay prose', async () => {
  const base = fixture([trip, trip, proposal.replace('下午', '晚上').replace('"下午"', '"晚上"'), proposal.replace('"去茶室"', '123'), proposal.replace('⟪/view⟫', 'Replace("午餐", "吃饭")\n⟪/view⟫'), proposal.slice(0, -9), proposal])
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
    expect(await read(server, id, collections)).not.toHaveProperty('interactiveUnavailable')
    for (const prompt of ['给个其他方案。', '再换一个。', '只动一处。', '还有其他选择吗？']) {
      await ask(server, id, prompt)
      expect(await current(server, id)).toEqual(sent)
      expect(JSON.stringify(await read(server, id))).not.toMatch(privateDraft)
    }
    await ask(server, id, '只改下午。')
    expect(await current(server, id)).toMatchObject({ ...sent, proposal: { change: { name: 'plan', value: '去茶室' } } })
  } finally {await server.close()}
}, 15_000)

test('a broken new view ends the previous task for facts and proposals, including after a restart and clone', async () => {
  const invalid = `请于 18 日前完成支付。\n<marker>\nroot = Col([a])\n$date = "mailto:invalid"\na = Input($date, "日期", "text")\n⟪/view⟫`
  const change = `建议 20 日。\n<marker>\nReplace("日期", "20 日")\n⟪/view⟫`
  const base = fixture([trip.replace('上午出发', '日期'), invalid, change, change, recipe])
  let server = await boot(base, { env })
  try {
    const id = await server.session()
    await ask(server, id, task)
    const original = await current(server, id)
    await ask(server, id, '写一封催款邮件。')
    expect(await read(server, id)).toMatchObject({ content: [{ text: '请于 18 日前完成支付。' }] })
    expect(await read(server, id)).not.toHaveProperty('bangentView')
    await server.close()
    server = await boot(base, { env })
    const copy = (await server.call<SessionAnswer>('POST', paths.clone(id))).body.session.id
    for (const session of [id, copy]) {
      await ask(server, session, '改成 20 日。')
      expect(await read(server, session)).not.toHaveProperty('bangentProposal')
      const snapshot = (await server.call<SessionSnapshot>('GET', `${paths.session(session)}?${capable}`)).body
      expect(snapshot.view.currentAnswer).toBeUndefined()
      expect(JSON.stringify(await server.snapshot(session))).not.toMatch(privateDraft)
    }
    const log = parseTestBody<Array<{ messages: Array<unknown> }>>(await Bun.file(`${base}/requests.json`).text())
    expect(log).toHaveLength(4)
    expect(JSON.stringify(log.slice(2).map(row => row.messages))).not.toMatch(/Current draft facts|bangentView|mailto:/)
    await ask(server, id, '两人要多少面粉？')
    expect((await current(server, id)).id).not.toBe(original.id)
  } finally {await server.close()}
}, 20_000)

test('a confirmed field is not a target for a different task with a coincident label or a truncated view', async () => {
  const next = `下午开会。\n<marker>\nroot = Col([a])\n$event = "开会"\na = Input($event, "下午", "text")\n⟪/view⟫`
  const base = fixture([trip, '收到。', next, proposal, '收到。', next.split('⟪/')[0], proposal])
  let server = await boot(base, { env })
  try {
    const id = await server.session()
    await ask(server, id, task)
    for (const value of ['10:30', '10:45']) {
      const initial = await current(server, id)
      const edit = { requestId: `manual${value.replace(':', '')}`, behavior: 'answerEdit', text: '', answerEdit: { ...baseline(initial), changes: [{ name: 'time', value }] } }
      const from = await server.snapshot(id)
      expect((await server.call('POST', paths.prompt(id), edit)).status).toBe(200)
      await events(server, id, from.cursor ?? '')
      const sent = await current(server, id)
      expect(values(sent).time).toBe(value)
      const { seen } = await ask(server, id, '再安排一天工作日会议。')
      expect(JSON.stringify(seen)).not.toContain('detached')
      expect(await read(server, id)).not.toHaveProperty('bangentView')
      await server.close()
      server = await boot(base, { env })
      await ask(server, id, '换个场地？')
      expect(await read(server, id)).not.toHaveProperty('bangentProposal')
      expect(await current(server, id)).toEqual(sent)
      const log = parseTestBody<Array<{ messages: Array<unknown> }>>(await Bun.file(`${base}/requests.json`).text())
      expect(JSON.stringify(log.at(-1)?.messages)).not.toMatch(/Current draft facts|bangentView|detached/)
      expect(JSON.stringify(log.at(-3)?.messages)).toContain(`Current draft facts:\\n上午出发：${value}`)
    }
  } finally {await server.close()}
}, 20_000)

test('later whole views cannot reset a confirmed draft, including its undo, after a restart', async () => {
  const base = fixture([trip, proposal, trip, '按新时间出发。', recipe, proposal])
  let server = await boot(base, { env })
  try {
    const id = await server.session()
    await ask(server, id, task)
    const initial = await current(server, id)
    const edit = { requestId: 'adjust', behavior: 'answerEdit', text: '只改下午。', answerEdit: { ...baseline(initial), changes: [{ name: 'time', value: '10:30' }] } }
    const from = await server.snapshot(id)
    expect((await server.call('POST', paths.prompt(id), edit)).status).toBe(200)
    await events(server, id, from.cursor ?? '')
    const proposed = await current(server, id)
    const action = { ...baseline(proposed), action: 'accept', requestId: 'go', proposalId: proposed.proposal?.proposalId }
    expect((await server.call('POST', paths.answer(id), action)).status).toBe(200)
    const accepted = await current(server, id)
    await server.close()
    server = await boot(base, { env })
    await ask(server, id, '如果下午下雨呢？')
    expect(await current(server, id)).toEqual(accepted)
    expect(await read(server, id)).not.toHaveProperty('bangentView')
    expect(await read(server, id, collections)).not.toHaveProperty('interactiveUnavailable')
    await ask(server, id, '现在几点出发？')
    await ask(server, id, '两人要多少面粉？')
    const local = await read(server, id)
    expect(local).toMatchObject({ bangentView: { program: quantities } })
    expect(local).not.toHaveProperty('bangentView.id')
    expect(await current(server, id)).toEqual(accepted)
    await server.close()
    server = await boot(base, { env })
    expect(await current(server, id)).toEqual(accepted)
    await ask(server, id, '还可以怎么改？')
    expect(await read(server, id)).not.toHaveProperty('bangentProposal')
    const log = parseTestBody<Array<{ messages: Array<unknown> }>>(await Bun.file(`${base}/requests.json`).text())
    expect(log[3].messages).toContainEqual(expect.objectContaining({ content: 'Current draft facts:\n上午出发：10:30\n午餐：吃面\n下午：去茶室' }))
    expect(JSON.stringify(log[5].messages)).not.toMatch(/Current draft facts|bangentView|\$count/)
    const undo = { ...baseline(accepted), action: 'undo', requestId: 'undo', undoId: accepted.undo?.undoId }
    expect((await server.call('POST', paths.answer(id), undo)).status).toBe(200)
    expect(values(await current(server, id))).toEqual({ time: '10:30', food: '吃面', plan: '游湖' })
  } finally {await server.close()}
}, 20_000)

const collections = `${capable}&collections=1`
const collect = '我来逐件登记展厅的设备，之后帮我按用途归类。'
const instructions = '逐行填写名称，勾选核对过的项。也可以直接发文字。'
const emptyList = `root = Col([rows])
$items = []
rows = Collection($items, "器材")`
const collectionReply = `${instructions}\n<marker>\n${emptyList}\n⟪/view⟫`
const rows = [{ text: '线缆', checked: false }, { text: '线缆', checked: true }]
const lines = '器材：\n☐ 线缆\n☑ 线缆'
const collectionEdit = (answer: CurrentAnswer, requestId: string, value: unknown) => ({
  requestId, behavior: 'answerEdit', text: '请按用途归类。', answerEdit: { ...baseline(answer), changes: [{ name: 'items', value }] },
})

test('both Pi delivery paths offer open entry by default, then only the remaining checked row is current', async () => {
  const base = fixture([collectionReply, null, null, null, null])
  put(`${agentDirOf(base)}/extensions/entry.ts`, `export default function (pi) {
    pi.on('before_provider_request', async ({ payload }) => {
      if (payload.model !== 'fake-1') return
      const file = Bun.file('${base}/entry.json')
      if (await file.exists()) return
      const native = payload.tools?.find(tool => tool.function.name === 'bangent_reply')?.function.description
      await Bun.write(file, JSON.stringify([payload.messages[0].content, native]))
    })
  }`)
  const server = await boot(base, { env })
  try {
    const id = await server.session()
    await ask(server, id, '素材我自己填，多少还没定。')
    const [system, native] = parseTestBody<[string, string]>(await Bun.file(`${base}/entry.json`).text())
    const rule = system.split('\n').find(line => line.includes('empty Collection'))
    if (!rule) {throw new Error('Missing open entry guidance')}
    expect(rule).toMatch(/User entry only.*task-specific forms.*fields.*TextArea/)
    expect(rule).toMatch(/without a purpose or count.*one empty Collection \(\[\]\).*first reply/)
    expect(rule).toContain('no extra fields or buttons')
    expect(rule).toContain('one entry and check state per line')
    expect(native).toContain(rule)

    const before = [{ text: '灯架', checked: false }, rows[0]]
    for (const [requestId, value] of [['add', before], ['revise', [rows[1]]]] as const) {
      const answer = await current(server, id, collections)
      const cursor = (await server.snapshot(id)).cursor ?? ''
      expect((await server.call('POST', paths.prompt(id), collectionEdit(answer, requestId, value))).status).toBe(200)
      await events(server, id, cursor, collections)
      await ask(server, id, '还剩哪些？')
    }
    const log = parseTestBody<Array<{ messages: Array<{ content: unknown }> }>>(await Bun.file(`${base}/requests.json`).text())
    expect(log).toHaveLength(5)
    expect(log[2].messages.at(-2)?.content).toBe('Current draft facts:\n器材：\n☐ 灯架\n☐ 线缆')
    expect(log[4].messages.at(-2)?.content).toBe('Current draft facts:\n器材：\n☑ 线缆')
  } finally {await server.close()}
}, 15_000)

test('collection submission writes one ordered user message, retries by value, and survives cold replay and clearing', async () => {
  const redraw = collectionReply.replace(instructions, '两条均为连接用。')
  const broken = collectionReply.replace('[]', '[1]')
  const base = fixture([collectionReply, '请继续。', redraw, '第二条已核对。', broken, '没有剩余记录。'])
  let server = await boot(base, { env })
  try {
    const id = await server.session()
    const send = (body: unknown) => server.call('POST', paths.prompt(id), body)
    await ask(server, id, collect)
    const initial = await current(server, id, collections)
    expect(initial.values).toEqual([{ name: 'items', value: [] }])
    expect(await read(server, id, collections)).toMatchObject({ bangentView: { id: initial.id, version: 2, program: emptyList } })
    await ask(server, id, '等我确认再处理。')
    const submit = collectionEdit(initial, 'inventory', rows)
    await server.call('PUT', paths.draft(id), { draft: submit.text })
    for (const invalid of [[{ ...rows[0], id: 'x' }], [{ text: 'a' }], [{ text: '  ', checked: true }], [...rows, { text: 'a', checked: 'false' }], Array.from({ length: 25 }, () => rows[0])]) {
      expect((await send(collectionEdit(initial, 'invalid', invalid))).status).toBe(400)
    }
    for (const unchanged of [[], 'a', true]) {
      expect((await send(collectionEdit(initial, 'unchanged', unchanged))).status).toBe(409)
    }
    expect((await send({ ...submit, text: 'a'.repeat(200_000) })).status).toBe(409)
    expect((await server.snapshot(id)).draft).toBe(submit.text)
    const file = server.pi.hosts.get(id)?.sessionFile
    if (!file) {throw new Error('Expected Pi session file')}
    expect(await Bun.file(file).text()).not.toMatch(/线缆|bangentChange/)
    const cursor = (await server.snapshot(id)).cursor ?? ''
    expect((await send(submit)).status).toBe(200)
    const replay = await events(server, id, cursor, collections)
    expect(JSON.stringify(replay)).not.toMatch(/interactiveUnavailable|bangentView/)
    expect(await read(server, id, collections)).toMatchObject({ content: [{ text: '两条均为连接用。' }] })
    const saved = await current(server, id, collections)
    expect(values(saved)).toEqual({ items: rows })
    expect(saved.revision).not.toBe(initial.revision)
    expect((await server.snapshot(id)).draft).toBe('')
    const readable = `${submit.text}\n\n${lines}`
    for (const query of ['', 'compact=1&openui=1', capable]) {
      const snapshot = (await server.call<SessionSnapshot>('GET', `${paths.session(id)}?${query}`)).body
      expect(snapshot.view.currentAnswer).toBeUndefined()
      const wire = JSON.stringify([snapshot, await events(server, id, cursor, query)])
      expect(wire).toContain(JSON.stringify(readable))
      expect(wire).not.toMatch(/\$items|bangent(?:View|Proposal|Change)|"checked"/)
    }
    const disk = await Bun.file(file).text()
    expect(disk).toContain(JSON.stringify(readable))
    expect(disk).toContain(JSON.stringify(submit.answerEdit.changes))
    expect(disk.match(/"bangentChange"/g)).toHaveLength(1)
    await server.close()
    server = await boot(base, { env })
    expect(await current(server, id, collections)).toEqual(saved)
    expect(await read(server, id, collections)).not.toHaveProperty('interactiveUnavailable')
    expect((await send(collectionEdit(initial, 'inventory', rows.map(({ checked, text }) => ({ checked, text }))))).status).toBe(200)
    expect((await send(collectionEdit(initial, 'inventory', [...rows].reverse()))).status).toBe(409)
    expect((await send({ ...submit, requestId: 'late' })).status).toBe(409)
    expect((await send(collectionEdit(saved, 'same', rows))).status).toBe(409)
    const clone = (await server.call<SessionAnswer>('POST', paths.clone(id))).body.session.id
    expect((await server.call('POST', paths.prompt(clone), collectionEdit(saved, 'wrong', []))).status).toBe(409)
    await ask(server, id, '核对过哪一条？')
    const before = (await server.snapshot(id)).cursor ?? ''
    expect((await send(collectionEdit(saved, 'clear', []))).status).toBe(200)
    await events(server, id, before, collections)
    expect(await read(server, id, collections)).toMatchObject({ interactiveUnavailable: true, content: [{ text: instructions }] })
    await ask(server, id, '还有多少？')
    expect(values(await current(server, id, collections))).toEqual({ items: [] })
    const log = parseTestBody<Array<{ collections: boolean; messages: Array<{ role: string; content: unknown }> }>>(await Bun.file(`${base}/requests.json`).text())
    expect(log).toHaveLength(6)
    expect(log.every(entry => entry.collections)).toBe(true)
    expect(JSON.stringify(log.map(row => row.messages))).not.toMatch(/⟪|⟫|bangent(?:View|Change)|interactiveUnavailable|\[object Object\]|\$items/)
    expect(JSON.stringify(log[1].messages)).not.toContain('Current draft facts')
    expect(log[2].messages.at(-1)).toMatchObject({ role: 'user', content: [{ type: 'text', text: readable }] })
    expect(log[2].messages.filter(item => JSON.stringify(item.content).includes('线缆'))).toHaveLength(1)
    expect(log[3].messages.at(-2)?.content).toBe(`Current draft facts:\n${lines}`)
    expect(log[4].messages.at(-1)?.content).toEqual([{ type: 'text', text: `${submit.text}\n\n器材（0）` }])
    expect(log[5].messages.at(-2)?.content).toBe('Current draft facts:\n器材（0）')
  } finally {await server.close()}
}, 25_000)

test('English collection headings match the preview, Pi message and later facts even on a Chinese client', async () => {
  const reply = collectionReply.replace('器材', 'Print samples').replace(instructions, 'You can also reply with one entry per line.')
  const base = fixture([reply, 'Saved.', 'One.', 'Cleared.', 'None.'])
  const server = await boot(base, { env })
  try {
    const id = await server.session()
    await ask(server, id, 'I will enter the titles here before you group them.')
    const entries = [{ text: 'Ink study', checked: true }]
    for (const [index, expected] of ['Print samples:\n☑ Ink study', 'Print samples (0)'].entries()) {
      const answer = await current(server, id, collections)
      const changes = [{ name: 'items', value: index === 0 ? entries : [] }]
      expect(answerEditText(answer, changes)).toBe(expected)
      const cursor = (await server.snapshot(id)).cursor ?? ''
      const body = { text: '', requestId: `prints-${index}`, behavior: 'answerEdit', answerEdit: { ...baseline(answer), changes } }
      expect((await server.request('POST', paths.prompt(id), body, { 'accept-language': 'zh' })).status).toBe(200)
      const replay = await events(server, id, cursor, collections)
      expect(JSON.stringify(replay)).toContain(JSON.stringify(expected))
      await ask(server, id, 'How many?')
      const log = parseTestBody<Array<{ messages: Array<{ content: unknown }> }>>(await Bun.file(`${base}/requests.json`).text())
      expect(log.at(-2)?.messages.at(-1)).toMatchObject({ role: 'user', content: [{ type: 'text', text: expected }] })
      expect(log.at(-1)?.messages.at(-2)?.content).toBe(`Current draft facts:\n${expected}`)
    }
  } finally {await server.close()}
}, 15_000)

test('collection metadata is opt-in across history, snapshots and SSE; v2 clears the previous draft', async () => {
  const server = await boot(fixture([view, collectionReply], true), { env })
  try {
    const id = await server.session()
    await ask(server, id, task)
    const old = await current(server, id)
    const { cursor, seen } = await ask(server, id, collect)
    expect(seen.map(frame => frame.record)).toContainEqual({ type: 'bangent_answer', currentAnswer: null })
    const active = await current(server, id, collections)
    expect(active.id).not.toBe(old.id)
    const resumed = await events(server, id, cursor, collections)
    expect(resumed.map(frame => frame.record)).toContainEqual({ type: 'bangent_answer', currentAnswer: active })
    expect(JSON.stringify(resumed.filter(frame => frame.record.type === 'message_update'))).not.toMatch(/⟪|⟫|Collection\(|\$items/)
    const hit = (await server.call<SessionSearchAnswer>('POST', paths.search(id), { query: '逐行填写' })).body.hits[0]
    for (const direction of [`before=${hit.before}`, `after=${hit.before.split(':')[0]}:${hit.messageIndex}`]) {
      const history = `${paths.history(id)}?${direction}`
      expect((await server.call<SessionHistory>('GET', `${history}&${collections}`)).body.messages.at(-1)).toMatchObject({ bangentView: { program: emptyList } })
      expect(await (await server.request('GET', `${history}&${capable}`)).text()).not.toContain('$items')
    }
    for (const mode of ['', 'compact=1&openui=1&collections=1', capable, `${collections}&collections=1`, `${capable}&collections=01`, `${collections}&trace=summary`]) {
      const snapshot = (await server.call<SessionSnapshot>('GET', `${paths.session(id)}?${mode}`)).body
      expect(snapshot.view.currentAnswer).toBeUndefined()
      const text = JSON.stringify([snapshot, await events(server, id, cursor, mode)])
      expect(text).toContain(instructions)
      expect(text).not.toMatch(/Collection\(|\$items|⟪|⟫/)
    }
    await server.call('PATCH', paths.session(id), { shared: true })
    const shared = await (await server.api.fetch(new Request(`http://localhost/api/shared/sessions/${id}?${collections}`))).text()
    expect(shared).toContain(instructions)
    expect(shared).not.toMatch(privateDraft)
  } finally {await server.close()}
}, 20_000)

test('collection failures explicitly fall back without inventing a display for prose or source', async () => {
  const body = '填写区域已就绪。'
  const bad = collectionReply.replace(instructions, body)
  const code = '```html\n<label>登记<input></label>\n```'
  const server = await boot(fixture([bad.replace('[]', '[1]'), bad.split('⟪/')[0], bad.replace('<marker>', '⟪stale:view⟫'), body, code, collectionReply.replace(instructions, code), collectionReply.replace('器材', '选题')]), { env })
  try {
    const id = await server.session()
    for (let i = 0; i < 3; i++) {
      const { cursor } = await ask(server, id, collect)
      const failed = { interactiveUnavailable: true, content: [{ type: 'text', text: body }] }
      expect(await read(server, id, collections)).toMatchObject(failed)
      expect(await read(server, id, capable)).not.toHaveProperty('interactiveUnavailable')
      const replay = await events(server, id, cursor, collections)
      expect(replay.map(frame => frame.record)).toContainEqual(expect.objectContaining({ type: 'message_end', message: expect.objectContaining(failed) }))
      expect(JSON.stringify(replay)).not.toMatch(/⟪|⟫|bangentView|\$items/)
    }
    for (const [prompt, text] of [[collect, body], ['给我完整 HTML 代码。', code]]) {
      await ask(server, id, prompt)
      const message = await read(server, id, collections)
      expect(message).toMatchObject({ content: [{ text }] })
      expect(message).not.toHaveProperty('interactiveUnavailable')
      expect(message).not.toHaveProperty('bangentView')
    }
    await ask(server, id, '把登记页的 HTML 源码完整贴出来。')
    const fenced = await read(server, id, collections)
    expect(fenced).toMatchObject({ interactiveUnavailable: true, content: [{ text: code }] })
    expect(fenced).not.toHaveProperty('bangentView')
    await ask(server, id, '在聊天中给我一页让我逐条录入选题，稍后请按受众分组。')
    expect((await current(server, id, collections)).program).toBe(emptyList.replace('器材', '选题'))
  } finally {await server.close()}
}, 20_000)

test('a confirmed collection cannot be rewritten by Pi or inherited by a detached view', async () => {
  const suggestion = `替换建议。\n<marker>\nReplace("器材", [{"text":"相机","checked":true}])\n⟪/view⟫`
  const server = await boot(fixture([collectionReply, suggestion, collectionReply, collectionReply.replace('器材', '选题')]), { env })
  try {
    const id = await server.session()
    await ask(server, id, collect)
    const initial = await current(server, id, collections)
    const before = (await server.snapshot(id)).cursor ?? ''
    expect((await server.call('POST', paths.prompt(id), collectionEdit(initial, 'rows', rows))).status).toBe(200)
    await events(server, id, before, collections)
    const saved = await current(server, id, collections)
    expect(saved.values).toEqual([{ name: 'items', value: rows }])
    expect(saved.proposal).toBeUndefined()
    expect(await read(server, id, collections)).not.toHaveProperty('bangentProposal')
    await ask(server, id, '先核对。')
    const repeated = await read(server, id, collections)
    expect(repeated).toMatchObject({ content: [{ text: instructions }] })
    expect(repeated).not.toHaveProperty('interactiveUnavailable')
    expect(repeated).not.toHaveProperty('bangentView')
    expect(await current(server, id, collections)).toEqual(saved)
    await ask(server, id, '再登记备选题目。')
    const detached = await read(server, id, collections)
    expect(detached).toMatchObject({ interactiveUnavailable: true, content: [{ text: instructions }] })
    expect(detached).not.toHaveProperty('bangentView')
    expect(await current(server, id, collections)).toEqual(saved)
  } finally {await server.close()}
}, 15_000)

test('a plain empty answer is not an editor failure; only a recognized attempt gets the editor notice', async () => {
  const base = fixture([' ', collectionReply.slice(instructions.length + 1)])
  let server = await boot(base, { env })
  try {
    const id = await server.session()
    const path = paths.session(id)
    const notices = [
      ['en', 'No readable answer. Please try again.', 'The editor is unavailable. You can reply in text.'],
      ['zh', '未收到可读的回答，请重试。', '填写区不可用，可以直接回复文字。'],
    ]
    for (const [index, prompt] of ['把这句话简化。', collect].entries()) {
      const { cursor } = await ask(server, id, prompt)
      for (const [language, empty, editor] of notices) {
        const expected = index === 0 ? empty : editor
        const headers = { 'accept-language': language }
        const snapshot = await server.request('GET', `${path}?${collections}`, undefined, headers)
        const last = parseTestBody<SessionSnapshot>(await snapshot.text()).view.messages.at(-1)
        expect(last).toMatchObject({ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: expected }] })
        expect(last).not.toHaveProperty('interactiveUnavailable')
        const stream = await server.request('GET', `${path}/events?${collections}`, undefined, { ...headers, 'last-event-id': cursor })
        const seen: Array<Frame> = []
        for await (const frame of frames(stream)) {
          seen.push(frame)
          if (frame.record.type === 'agent_settled') {break}
        }
        expect(seen.flatMap(frame => JSON.stringify(frame).includes(expected) ? [frame.record.type] : [])).toEqual(['message_end'])
        expect(JSON.stringify(seen)).not.toContain(index === 0 ? editor : empty)
        expect(JSON.stringify(seen)).not.toMatch(/interactiveUnavailable|bangentView|⟪|⟫/)
      }
    }
    await server.close()
    server = await boot(base, { env })
    for (const [language, empty, editor] of notices) {
      const snapshot = await server.request('GET', `${path}?${collections}`, undefined, { 'accept-language': language })
      const replies = parseTestBody<SessionSnapshot>(await snapshot.text()).view.messages.filter(m => m.role === 'assistant')
      expect(replies).toMatchObject([{ content: [{ text: empty }] }, { content: [{ text: editor }] }])
      for (const query of [capable, 'compact=1', 'trace=summary']) {
        const legacy = await server.request('GET', `${path}?${query}`, undefined, { 'accept-language': language })
        const messages = parseTestBody<SessionSnapshot>(await legacy.text()).view.messages
        expect(messages.find(message => message.role === 'assistant')).toMatchObject({ content: [{ text: empty }] })
      }
    }
  } finally {await server.close()}
}, 15_000)

test('collection stop keeps the readable alternative; missing prose gets one localized fallback', async () => {
  const server = await boot(fixture([collectionReply, collectionReply.slice(instructions.length + 1)], true), { env })
  try {
    const id = await server.session()
    const stopped = await ask(server, id, collect, true)
    expect(JSON.stringify(stopped.seen)).not.toMatch(/⟪|⟫|bangentView|\$items/)
    expect(await read(server, id, collections)).toMatchObject({ stopReason: 'aborted', interactiveUnavailable: true, content: [{ text: instructions }] })
    await ask(server, id, collect)
    const fallback = await read(server, id, collections)
    expect(fallback).toMatchObject({ content: [{ text: 'The editor is unavailable. You can reply in text.' }] })
    expect(fallback).not.toHaveProperty('interactiveUnavailable')
    const zh = await server.request('GET', `${paths.session(id)}?${collections}`, undefined, { 'accept-language': 'zh' })
    expect(await zh.text()).toContain('填写区不可用，可以直接回复文字。')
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
