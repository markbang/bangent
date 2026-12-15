import type { ForkPoints, SessionAnswer, SessionListPage } from '@bangent/protocol'
import { afterEach, expect, test } from 'bun:test'
import { recentProjectReplies } from '../../agent/src/pi/recent-reply'
import { assistantText, boot, cleanup, follow, settled, tempBase } from './helpers'
import type { Booted } from './helpers'

let server: Booted
afterEach(async () => {
  await server?.close()
  cleanup()
})

async function editor(id: string, command = '/brief') {
  const from = await server.snapshot(id)
  const sent = server.prompt(id, command)
  const { view } = await follow(server, id, view => view.dialogs.length > 0, { from })
  const dialog = view.dialogs[0]
  if (dialog.method !== 'editor') {throw new Error('Expected a brief editor')}
  return {
    draft: dialog.prefill,
    async answer(value?: string, confirm?: boolean) {
      const reply = value === undefined ? { cancelled: true } : { value }
      expect((await server.call('POST', `/api/sessions/${id}/ui/${dialog.id}`, reply)).status).toBe(200)
      if (confirm !== undefined) {
        const next = (await server.snapshot(id)).view.dialogs[0]
        expect(next.method).toBe('confirm')
        expect((await server.call('POST', `/api/sessions/${id}/ui/${next.id}`, { confirmed: confirm })).status).toBe(200)
      }
      expect((await sent).body).toEqual({ disposition: 'handled' })
    },
  }
}

async function chat(id: string, text: string) {
  const from = await server.snapshot(id)
  expect((await server.prompt(id, text)).status).toBe(200)
  return (await follow(server, id, settled, { from })).view
}

async function waitForSummary(base: string, decision: string) {
  const summaries = new Bun.Glob('data/project-memory/**/memory_summary.md')
  for (let i = 0; i < 100; i++) {
    for (const file of summaries.scanSync({ cwd: base, absolute: true })) {
      if ((await Bun.file(file).text()).includes(decision)) {return}
    }
    await Bun.sleep(50)
  }
  throw new Error(`No consolidated decision: ${server.logs.join('; ')}`)
}

test('a user decision survives other chats and restart, but not deletion of its source', async () => {
  const base = tempBase()
  server = await boot(base, { env: { BANGENT_MEMORY_IDLE_MS: '30' } })
  server.pi.projects.create('Atlas')
  const first = await server.session('Atlas')
  expect(assistantText(await chat(first, '[[decision: Decision: 展会选址杭州]]'))).toBe('OK')
  await waitForSummary(base, '展会选址杭州')
  await server.close()
  server = await boot(base)
  server.pi.projects.create('Other')
  for (let i = 0; i < 4; i++) {await chat(await server.session('Atlas'), `unrelated ${i}`)}
  const shared = await server.session('Atlas')
  await server.call('PATCH', `/api/sessions/${shared}`, { shared: true })
  expect(assistantText(await chat(shared, '[[recall]]'))).not.toContain('杭州')
  expect(assistantText(await chat(await server.session('Other'), '[[recall]]'))).not.toContain('杭州')
  const next = await server.session('Atlas')
  const answer = assistantText(await chat(next, '[[recall]] 展会选址在哪里？'))
  expect(answer).toContain('展会选址杭州')
  expect(answer).toContain(`"source":"/s/${first}"`)
  await server.call('DELETE', `/api/sessions/${next}`)
  expect((await server.call('DELETE', `/api/sessions/${first}`)).status).toBe(200)
  expect(assistantText(await chat(await server.session('Atlas'), '[[recall]] 展会选址在哪里？'))).not.toContain('杭州')
}, 45_000)

test('disabling recall still honors archive and project deletion across restarts', async () => {
  const base = tempBase()
  const enabled = { env: { BANGENT_MEMORY_IDLE_MS: '20' } }
  server = await boot(base, enabled)
  server.pi.projects.create('Atlas')
  server.pi.projects.create('Other')
  const source = await server.session('Atlas')
  await chat(source, '[[decision: Decision: 杭州]]')
  await waitForSummary(base, '杭州')
  await chat(await server.session('Other'), '[[decision: Decision: 南京]]')
  await waitForSummary(base, '南京')
  await server.close()
  server = await boot(base, { env: { BANGENT_MEMORY_IDLE_MS: '0' } })
  expect(assistantText(await chat(await server.session('Atlas'), '[[recall]]'))).not.toContain('杭州')
  expect((await server.call('PATCH', `/api/sessions/${source}`, { archived: true })).status).toBe(200)
  expect((await server.call('DELETE', '/api/projects/Other')).status).toBe(204)
  await server.close()
  server = await boot(base)
  server.pi.projects.create('Other')
  expect(assistantText(await chat(await server.session('Atlas'), '[[recall]]'))).not.toContain('杭州')
  expect(assistantText(await chat(await server.session('Other'), '[[recall]]'))).not.toContain('南京')
}, 45_000)

test('the daily project budget includes consolidation and survives a restart', async () => {
  const base = tempBase()
  const enabled = { env: { BANGENT_MEMORY_IDLE_MS: '20' } }
  server = await boot(base, enabled)
  server.pi.projects.create('Atlas')
  const source = await server.session('Atlas')
  const records = new Bun.Glob('data/project-memory/**/rollout_summaries/*.md')
  const count = () => [...records.scanSync({ cwd: base })].length
  for (let i = 1; i <= 11; i++) {
    await chat(source, `[[decision: Decision: Venue ${i}]]`)
    if (i === 1) {await waitForSummary(base, 'Venue 1')}
    for (let attempts = 0; attempts < 100 && count() < i; attempts++) {await Bun.sleep(30)}
    expect(count()).toBe(i)
  }
  await server.close()
  server = await boot(base, enabled)
  await chat(source, '[[decision: Decision: Overflow]]')
  server.pi.projects.create('Other')
  await chat(await server.session('Other'), '[[decision: Decision: Elsewhere]]')
  await waitForSummary(base, 'Elsewhere')
  expect(count()).toBe(12)
  expect(assistantText(await chat(await server.session('Atlas'), '[[recall]]'))).not.toContain('Overflow')
}, 45_000)

test('a normal chat picks up completed work across a restart without a command or an extra turn', async () => {
  const base = tempBase()
  server = await boot(base)
  server.pi.projects.create('Atlas')
  server.pi.projects.create('Other')
  const first = await server.session('Atlas')
  await chat(first, '[[echo]] 已选定杭州，下一步确认场地')
  await chat(first, '[[echo]] 好的')
  await server.close()
  server = await boot(base)
  const next = await server.session('Atlas')
  const view = await chat(next, '[[recall]]')
  expect(assistantText(view)).toContain('已选定杭州，下一步确认场地')
  expect(assistantText(view)).toContain(`"source":"/s/${first}"`)
  expect(assistantText(view)).not.toContain('[[echo]]')
  expect(view.messages.filter(message => message.role === 'user')).toHaveLength(1)
  expect(view.dialogs).toEqual([])
  expect(assistantText(await chat(await server.session('Other'), '[[recall]]'))).not.toContain('杭州')
  await server.call('DELETE', `/api/sessions/${next}`)
  await server.call('DELETE', `/api/sessions/${first}`)
  expect(assistantText(await chat(await server.session('Atlas'), '[[recall]]'))).not.toContain('杭州')
}, 30_000)

test('a fork contributes its own replies, not the archived original’s replies', async () => {
  server = await boot(tempBase())
  const original = await server.session()
  await chat(original, '[[echo]] 原方案：杭州')
  await chat(original, '换个场地')
  const points = await server.call<ForkPoints>('GET', `/api/sessions/${original}/fork-points`)
  const { entryId } = points.body.messages[1]
  const copy = (await server.call<SessionAnswer>('POST', `/api/sessions/${original}/fork`, { entryId })).body.session.id
  expect(assistantText((await server.snapshot(copy)).view)).toContain('原方案：杭州')
  await server.call('PATCH', `/api/sessions/${original}`, { archived: true })
  await chat(copy, '[[echo]] 新方案：南京')
  const answer = assistantText(await chat(await server.session(), '[[recall]]'))
  expect(answer).toContain('新方案：南京')
  expect(answer).toContain(`/s/${copy}`)
  expect(answer).not.toContain('原方案：杭州')
}, 30_000)

test('a clone does not extract inherited decisions into long-term memory', async () => {
  const base = tempBase()
  server = await boot(base, { env: { BANGENT_MEMORY_IDLE_MS: '0' } })
  const original = await server.session()
  await chat(original, '[[decision: Decision: 原方案杭州]]')
  const copy = (await server.call<SessionAnswer>('POST', `/api/sessions/${original}/clone`)).body.session.id
  await server.call('PATCH', `/api/sessions/${original}`, { archived: true })
  await server.close()
  server = await boot(base, { env: { BANGENT_MEMORY_IDLE_MS: '30' } })
  await chat(copy, '[[decision: Decision: 新方案南京]]')
  await waitForSummary(base, '方案')
  const answer = assistantText(await chat(await server.session(), '[[recall]] 方案'))
  expect(answer).toContain('新方案南京')
  expect(answer).not.toContain('原方案杭州')
}, 30_000)

test('project excerpts respect visibility changes during a transcript read', async () => {
  server = await boot(tempBase())
  const source = await server.session()
  await chat(source, '[[echo]] read in flight')
  const next = await server.session()
  const owner = server.store.forOwner(server.ownerId)
  const project = server.store.projectBrief(next, owner.get(next)!.cwd)!
  const excerpts = () => recentProjectReplies(project, next, text => text)
  expect((await excerpts()).flat().map(reply => reply.text)).toEqual(['read in flight'])
  const sharing = excerpts()
  owner.setShared(next, true)
  expect(await sharing).toEqual([])
  owner.setShared(next, false)
  const archiving = excerpts()
  owner.setArchived(source, true)
  expect(await archiving).toEqual([])
}, 30_000)

test('an archived destination does not pull in replies from active project chats', async () => {
  server = await boot(tempBase())
  const first = await server.session()
  await chat(first, '[[echo]] active project detail')
  const archived = await server.session()
  expect((await server.call('PATCH', `/api/sessions/${archived}`, { archived: true })).status).toBe(200)
  expect(assistantText(await chat(archived, '[[recall]]'))).not.toContain('active project detail')
}, 30_000)

test('a shared destination or archived source does not carry over private replies', async () => {
  server = await boot(tempBase())
  const first = await server.session()
  await chat(first, '[[echo]] private project detail')
  const shared = await server.session()
  expect((await server.call('PATCH', `/api/sessions/${shared}`, { shared: true })).status).toBe(200)
  const answer = assistantText(await chat(shared, '[[recall]]'))
  expect(answer).not.toContain('private project detail')
  expect(answer).not.toContain(first)
  expect((await server.call('PATCH', `/api/sessions/${first}`, { archived: true })).status).toBe(200)
  expect(assistantText(await chat(await server.session(), '[[recall]]'))).not.toContain('private project detail')
}, 30_000)

test('opening the project brief does not displace recent work or add empty chats to history', async () => {
  server = await boot(tempBase())
  const history = async () => (await server.call<SessionListPage>('GET', '/api/sessions')).body
  const sources: Array<string> = []
  for (const text of ['north gate', 'name cards', 'staff rota']) {
    const id = await server.session()
    await chat(id, `[[echo]] ${text}`)
    sources.unshift(id)
  }
  expect((await server.call('PATCH', `/api/sessions/${sources[2]}`, { title: '/brief' })).status).toBe(200)
  const empty = await server.session()
  for (const id of [empty, empty, await server.session(), await server.session()]) {
    await (await editor(id)).answer()
  }
  const list = await history()
  expect(list.sessions.map(row => row.id)).toEqual(sources)
  expect(list.counts).toEqual({ '.': 3 })
  const answer = assistantText(await chat(await server.session(), '[[recall]]'))
  for (const id of sources) {expect(answer).toContain(`/s/${id}`)}

  await (await editor(empty)).answer('Next: write the notice')
  expect((await history()).sessions).toHaveLength(4)
  const continued = assistantText(await chat(empty, '[[recall]]'))
  expect(continued).toContain('Next: write the notice')
  expect(continued).not.toContain('north gate')
  const withArgs = await server.session()
  await (await editor(withArgs, '/brief my words')).answer()
  expect((await history()).sessions[0]).toMatchObject({ id: withArgs, title: '/brief my words', hasMessages: true })
  await (await editor(empty)).answer()
  expect((await history()).sessions[0]).toMatchObject({ id: empty, title: '[[recall]]', hasMessages: true })
}, 30_000)

test('a reviewed handoff reaches only this project, outside chat history, even after restart', async () => {
  const base = tempBase()
  server = await boot(base)
  server.pi.projects.create('Atlas')
  server.pi.projects.create('Other')
  const first = await server.session('Atlas')
  await chat(first, '[[echo]] pick the port')
  const proposal = await editor(first, '/handoff')
  expect(proposal.draft).toContain('pick the port')
  await proposal.answer('Next: test port 8721')
  await server.close()
  server = await boot(base)
  const fresh = await server.session('Atlas')
  const view = await chat(fresh, '[[recall]]')
  expect(assistantText(view)).toContain('Next: test port 8721')
  expect(view.messages.filter(message => message.role === 'user')).toHaveLength(1)
  expect(assistantText(await chat(await server.session('Other'), '[[recall]]'))).not.toContain('8721')
  const stale = await editor(first)
  expect(stale.draft).toBe('Next: test port 8721')
  await (await editor(fresh)).answer('Use port 9000')
  await stale.answer('Overwrite')
  const current = await editor(first)
  expect(current.draft).toBe('Use port 9000')
  await current.answer()
  expect(assistantText(await chat(first, '[[recall]]'))).toContain('Use port 9000')
  expect((await server.call('DELETE', '/api/projects/Atlas')).status).toBe(204)
  server.pi.projects.create('Atlas')
  const empty = await editor(await server.session('Atlas'))
  expect(empty.draft).toBe('')
  await empty.answer()
}, 45_000)

test('deleting the source chat keeps the brief; clearing it requires confirmation', async () => {
  server = await boot(tempBase())
  const first = await server.session()
  await (await editor(first)).answer('Keep this decision')
  expect((await server.call('DELETE', `/api/sessions/${first}`)).status).toBe(200)
  const next = await server.session()
  const brief = await editor(next)
  expect(brief.draft).toBe('Keep this decision')
  await brief.answer('', false)
  const kept = await editor(next)
  expect(kept.draft).toBe('Keep this decision')
  await kept.answer('', true)
  expect(assistantText(await chat(next, '[[recall]]'))).not.toContain('Keep this decision')
}, 30_000)
