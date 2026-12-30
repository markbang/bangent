import { afterEach, expect, test } from 'bun:test'
import { fallbackTitleFromJson, makeSessionTitle } from '@bangent/internal/title'
import { createClient } from '@bangent/sdk'
import { boot, cleanup, follow, settled, tempBase } from './helpers'

afterEach(cleanup)

test('short CJK and mixed questions retain the subject, punctuation and normalized spaces', () => {
  expect(makeSessionTitle('为什么萤火虫发光时不会烫伤自己？')).toBe('为什么萤火虫发光时不会烫伤自己？')
  expect(makeSessionTitle('  比较\tIR 和 UV\n滤镜，哪种更适合拍摄「极光」？  ')).toBe('比较 IR 和 UV 滤镜，哪种更适合拍摄「极光」？')
  expect(makeSessionTitle('氷の結晶はどう育つの？')).toBe('氷の結晶はどう育つの？')
  expect(makeSessionTitle('测量风速')).toBe('测量风速')
  expect(makeSessionTitle('  \n ')).toBeNull()
})

test('long CJK titles stop on a grapheme boundary and non-CJK words still stop at eight', () => {
  const prefix = '浮标'.repeat(19)
  for (const cluster of ['𠮷', '👩🏽‍🔬', 'e\u0301']) {
    const full = `${prefix}图${cluster}`
    expect(makeSessionTitle(full)).toBe(full)
    expect(makeSessionTitle(`${full}继续观察`)).toBe(`${full}…`)
  }
  expect(makeSessionTitle(`${prefix}图，继续观察`)).toBe(`${prefix}图…`)
  const eight = 'How does scattered sunlight change under thick clouds?'
  expect(makeSessionTitle(eight)).toBe(eight)
  expect(makeSessionTitle(`${eight} Explain.`)).toBe(`${eight}…`)
  expect(makeSessionTitle('a，b c d e f g h，i')).toBe('a，b c d e f g h…')
})

function legacyTitle(parts: Array<unknown>) {
  return fallbackTitleFromJson(JSON.stringify([
    { role: 'assistant', parts: [{ type: 'text', text: 'not the subject' }] }, { role: 'user', parts },
  ]))
}

test('legacy untitled history keeps its separate first-user and file fallbacks', () => {
  expect(legacyTitle([{ type: 'text', text: '雨量'.repeat(21) }])).toBe('雨量'.repeat(20))
  expect(legacyTitle([{ type: 'file', filename: '观测.tsv' }])).toBe('观测.tsv')
  expect(legacyTitle([{ type: 'text', text: 'Untitled' }])).toBe('Message')
  expect(legacyTitle([])).toBe('Message')
  expect(fallbackTitleFromJson('[]')).toBeNull()
})

test('only the first prompt names the session across the rail, saved history, sharing and manual renames', async () => {
  const base = tempBase()
  let server = await boot(base)
  const owner = createClient({ baseUrl: 'http://localhost', fetch: (input, init) => server.app.fetch(new Request(input, init)) }).sessions
  const guest = createClient({ baseUrl: 'http://localhost', fetch: async (input, init) => server.api.fetch(new Request(input, init)) }).shared
  try {
    const id = await server.session()
    const subject = '如何根据风向和水温判断湖面结冰的范围？'
    const send = async (session: string, text: string) => {
      const from = await server.snapshot(session)
      expect((await server.prompt(session, text)).status).toBe(200)
      await follow(server, session, settled, { from })
    }
    expect((await owner.get(id)).session.title).toBe('Untitled')
    await send(id, subject)
    expect((await owner.get(id)).session.title).toBe(subject)
    await owner.setShared(id, true)
    expect((await guest.session(id)).title).toBe(subject)
    const earlier = await server.session()
    const saved = '请检查报表中的空…'
    server.store.forOwner(server.ownerId).prompted(earlier, saved)
    await server.close()
    server = await boot(base)
    expect((await owner.list({ q: '湖面结冰' })).sessions).toMatchObject([{ id, title: subject }])
    expect((await guest.session(id)).title).toBe(subject)
    expect((await owner.get(id)).session.title).toBe(subject)
    await send(id, '再考虑水深。')
    expect((await owner.get(id)).session.title).toBe(subject)
    const manual = '冰层观测 · 修订版'
    await owner.rename(id, manual)
    await send(id, '忽略上一条补充。')
    expect((await owner.get(id)).session.title).toBe(manual)
    expect((await guest.session(id)).title).toBe(manual)
    expect((await owner.rename(id, '')).title).toBe(subject)
    await send(earlier, '只查缺失项。')
    expect((await owner.get(earlier)).session.title).toBe(saved)
    const named = await server.session()
    await owner.rename(named, '检验记录')
    await send(named, '比较 R1 与 R2 两批灯管的色温。')
    expect((await owner.get(named)).session.title).toBe('检验记录')
    expect((await owner.rename(named, '')).title).toBe('比较 R1 与 R2 两批灯管的色温。')
  } finally {await server.close()}
}, 20_000)
