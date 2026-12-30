import type { JsonObject } from '@bangent/protocol'
import { afterEach, expect, setSystemTime, test } from 'bun:test'
import { openUIFixtureExtension } from '../../../apps/web/e2e/openui-fixtures'
import { deliverNext } from '../../agent/src/follow-ups/worker'
import { agentDirOf, boot, cleanup, follow, put, settled, tempBase } from './helpers'
import type { Booted } from './helpers'

let server: Booted
let cwd: string
afterEach(async () => {
  setSystemTime()
  await server?.close()
  cleanup()
})

async function start(ci = false) {
  const base = tempBase()
  put(`${agentDirOf(base)}/extensions/reply.ts`, openUIFixtureExtension(`${base}/next-reply.json`))
  server = await boot(base, ci ? {
    env: { BANGENT_SANDBOX_URL: 'http://sandbox.invalid', BANGENT_SANDBOX_TOKEN: crypto.randomUUID() },
    sandboxFetch: async () => { throw new Error('Unexpected sandbox call') },
  } : {})
  cwd = server.pi.projects.create('Atlas').path
}

const chat = () => server.session('Atlas')
async function send(id: string, text: string) {
  const from = await server.snapshot(id)
  expect((await server.prompt(id, text)).status).toBe(200)
  await follow(server, id, settled, { from })
}

async function answer(id: string, prompt: string, name: string, args: JsonObject, confirmed = true) {
  const path = `${server.base}/next-reply.json`
  put(path, { cwd, prompt, toolCall: { name, arguments: args } })
  const from = await server.snapshot(id)
  expect((await server.prompt(id, prompt)).status).toBe(200)
  const { view } = await follow(server, id, (view, record) => !!view.dialogs.length || settled(view, record), { from })
  const dialog = view.dialogs[0]
  expect(dialog?.method).toBe('confirm')
  expect(await Bun.file(path).exists()).toBe(false)
  const { messages } = (await server.snapshot(id)).view
  const user = messages.filter(m => m.role === 'user').at(-1)?.content
  expect(typeof user === 'string' ? user : user?.map(part => part.type === 'text' ? part.text : '').join('')).toBe(prompt)
  const calls = messages.flatMap(m => m.role === 'assistant' ? m.content.filter(part => part.type === 'toolCall') : [])
  expect(calls.at(-1)?.name).toBe(name)
  expect(calls.at(-1)?.arguments).toEqual(args)
  expect((await server.call('POST', `/api/sessions/${id}/ui/${dialog.id}`, { confirmed })).status).toBe(200)
  await follow(server, id, settled, { from })
  return dialog
}

const notes = async (id: string) => (await server.snapshot(id)).view.messages.flatMap(m => m.role === 'custom' ? [m.content] : [])
const daily = { action: 'digest', daily: '18:20', timeZone: 'Asia/Shanghai' }

test.each(['zh', 'en'])('natural %s requests confirm and deliver in the user’s language without a tool language', async language => {
  setSystemTime(new Date('2026-12-30T08:00:00+08:00'))
  await start()
  const zh = language === 'zh'
  const source = await chat()
  const update = zh ? 'Planning complete' : '场地已确认'
  await send(source, `[[echo]] ${update}`)
  await server.call('PATCH', `/api/sessions/${source}`, { title: 'Fair' })
  const id = await chat()
  const text = zh ? '以后通知先写风险。' : 'Always put risks first in future notices.'
  expect(await answer(id, text, 'project_default', { action: 'add', text })).toMatchObject({
    title: zh ? '今后在这个项目里沿用？' : 'Use by default in this project?',
    message: `Atlas · ${zh ? '仅限私有对话' : 'Private chats only'}\n\n${text}`,
  })
  expect((await server.call('GET', `/api/sessions/${id}/project-defaults?project=Atlas`)).body).toMatchObject({ defaults: [{ text }] })
  const request = zh ? '每天上海时间 18:20 把项目日报发到这里。' : 'Send the project digest here daily at 18:20 Shanghai time.'
  expect(await answer(id, request, 'follow_up', daily, false)).toMatchObject({ title: zh ? '在此对话提醒？' : 'Schedule in this chat?' })
  expect(server.store.followUps.list(id)).toEqual([])
  expect(await answer(id, request, 'follow_up', daily)).toMatchObject({
    title: zh ? '在此对话提醒？' : 'Schedule in this chat?',
    message: `${zh ? '有新回复时，将同项目其他私聊的标题和摘录保存到此对话' : 'Save titles and excerpts here when other private project chats have new replies'} · 18:20 Asia/Shanghai`,
  })
  const [job] = server.store.followUps.list(id)
  expect(job.plan).toMatchObject({ kind: 'digest', language })
  expect(await deliverNext(server.store, server.pi, job.due)).toBe(true)
  expect(await notes(id)).toEqual([`${zh ? '项目日报' : 'Project digest'}\nFair\n${update}`])
}, 20_000)

test('a numeric reply uses the preceding user turn, not a tool result or its explicit language', async () => {
  await start()
  const id = await chat()
  const request = '以后进度用 Markdown，另请稍后提醒我确认场地。'
  expect(await answer(id, request, 'project_default', { action: 'add', text: 'Use Markdown', language: 'en' })).toMatchObject({
    title: 'Use by default in this project?', message: 'Atlas · Private chats only\n\nUse Markdown',
  })
  const reminder = { action: 'reminder', delayMinutes: 5, text: 'Review venue' }
  expect(await answer(id, '5', 'follow_up', reminder)).toMatchObject({ title: '在此对话提醒？' })
  const [job] = server.store.followUps.list(id)
  expect(await deliverNext(server.store, server.pi, job.due)).toBe(true)
  expect(await notes(id)).toEqual(['提醒 · Review venue'])
  expect(await answer(id, 'Use “风险优先” from now on.', 'project_default', { action: 'add', text: '风险优先' })).toMatchObject({
    title: 'Use by default in this project?', message: 'Atlas · Private chats only\n\n风险优先',
  })
}, 20_000)

test('the current request controls the confirmation, not the saved language of an existing digest', async () => {
  await start()
  const id = await chat()
  expect(await answer(id, '每天发项目日报', 'follow_up', { ...daily, language: 'en' })).toMatchObject({ title: 'Schedule in this chat?' })
  const [job] = server.store.followUps.list(id)
  expect(await answer(id, '日报改到上午 10 点', 'follow_up', { action: 'digest', daily: '10:00', id: job.id })).toMatchObject({
    title: '更改日报时间？', message: '有新回复时，将同项目其他私聊的标题和摘录保存到此对话 · 10:00 Asia/Shanghai',
  })
  expect(await answer(id, 'Pause it', 'follow_up', { action: 'pause', language: 'zh', id: job.id })).toMatchObject({
    title: '暂停跟进？', message: expect.stringContaining('恢复后从下一个发送时间继续'),
  })
  expect(server.store.followUps.list(id)).toMatchObject([{ paused: true, plan: { ...job.plan, daily: '10:00' } }])
}, 20_000)

test('a Chinese main clause with an English repo and CI jargon confirms and delivers in Chinese', async () => {
  await start(true)
  const id = await chat()
  const target = { repo: 'demo/project', pr: 42, action: 'ci' }
  expect(await answer(id, 'demo/project#42 的 CI 跑完告诉我。', 'follow_up', target)).toMatchObject({
    title: '在此对话提醒？', message: 'demo/project#42 · 每两分钟检查 CI，最长 24 小时',
  })
  server.pi.followUp.check = async () => 'passed'
  const [job] = server.store.followUps.list(id)
  expect(await deliverNext(server.store, server.pi, job.due)).toBe(true)
  expect(await notes(id)).toEqual(['CI · demo/project#42 · 检查通过'])
}, 20_000)
