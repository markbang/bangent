import { paths } from '@bangent/protocol'
import type { JsonObject, SessionSnapshot } from '@bangent/protocol'
import { afterEach, expect, test } from 'bun:test'
import { assistantText, boot, cleanup, follow, parseTestBody, settled, tempBase } from './helpers'
import type { Booted } from './helpers'

let server: Booted
afterEach(async () => {
  await server?.close()
  cleanup()
})

const add = { action: 'add', text: '周报先写风险', language: 'zh' }
const replacement = '周报先写进度'

async function propose(id: string, input: JsonObject) {
  const from = await server.snapshot(id)
  expect((await server.prompt(id, `[[project_default: ${JSON.stringify(input)}]]`)).status).toBe(200)
  const { view, last } = await follow(server, id, (view, record) => !!view.dialogs.length || settled(view, record), { from })
  const dialog = view.dialogs[0]
  expect(dialog?.method).toBe('confirm')
  return { id, from: { ...from, view, cursor: last }, path: `/api/sessions/${id}/ui/${dialog.id}` }
}

async function change(id: string, input: JsonObject, confirmed = true) {
  const { path, from } = await propose(id, input)
  expect((await server.call('POST', path, { confirmed })).status).toBe(200)
  const { view } = await follow(server, id, settled, { from })
  const receipt = assistantText({ ...view, messages: view.messages.slice(from.view.messages.length) })
  if (confirmed) {
    expect(receipt).toContain(input.action === 'remove' ? 'Removed' : 'Saved')
    expect(receipt).not.toContain(add.text)
    expect(receipt).not.toContain(replacement)
  } else {
    expect(receipt).toContain('Not confirmed')
  }
}

async function expectExpired({ id, path, from }: Awaited<ReturnType<typeof propose>>, reason: string) {
  const { view, records } = await follow(server, id, settled, { from })
  expect(view.dialogs).toEqual([])
  expect(records.filter(record => record.type === 'bangent_ui_closed')).toEqual([{ type: 'bangent_ui_closed', id: from.view.dialogs[0].id }])
  const error = { toolName: 'project_default', isError: true }
  const details = 'project-default-expired'
  expect(records.filter(record => record.type === 'tool_execution_end')).toMatchObject([
    { ...error, result: { details, content: [{ type: 'text', text: reason }] } },
  ])
  expect(records.filter(record => record.type === 'turn_start')).toHaveLength(1)
  expect(records.at(-1)).toMatchObject({ type: 'agent_settled', aborted: false })
  expect(assistantText(view)).toContain(reason)
  const compact = await server.call<SessionSnapshot>('GET', `/api/sessions/${id}?compact=1`)
  expect(compact.body.view.dialogs).toEqual([])
  expect(compact.body.view.messages.find(message => message.role === 'toolResult')).toMatchObject({ ...error, details, outputDeferred: true, content: [] })
  for (const confirmed of [true, false]) {expect((await server.call('POST', path, { confirmed })).status).toBe(404)}
}

async function recall(project = 'Atlas', shared = false) {
  const id = await server.session(project)
  if (shared) {expect((await server.call('PATCH', `/api/sessions/${id}`, { shared })).status).toBe(200)}
  const from = await server.snapshot(id)
  expect((await server.prompt(id, '[[recall]]')).status).toBe(200)
  const { view } = await follow(server, id, settled, { from })
  expect(view.messages.filter(message => message.role === 'user')).toHaveLength(1)
  // Keep the fake model's echo out of subsequent project excerpts.
  expect((await server.call('DELETE', `/api/sessions/${id}`)).status).toBe(200)
  return assistantText(view)
}

function confirmedDefaults(context: string): Array<{ id: string; text: string }> {
  const match = /Confirmed project defaults: (\[.*?\])/.exec(context)
  expect(match).not.toBeNull()
  return parseTestBody(match![1])
}

test('only confirmed defaults survive restart and reach private chats until the project is deleted', async () => {
  const base = tempBase()
  server = await boot(base)
  server.pi.projects.create('Atlas')
  const source = await server.session('Atlas')
  await change(source, add, false)
  expect(await recall()).not.toContain(add.text)
  await change(source, add)
  await server.close()
  server = await boot(base, { env: { BANGENT_MEMORY_IDLE_MS: '0' } })
  server.pi.projects.create('Other')
  expect(await recall()).toContain(add.text)
  expect(await recall('Other')).not.toContain(add.text)
  expect(await recall('Atlas', true)).not.toContain(add.text)
  expect((await server.call('DELETE', '/api/projects/Atlas')).status).toBe(204)
  server.pi.projects.create('Atlas')
  expect(await recall()).not.toContain(add.text)
}, 30_000)

test('replacing or removing a default expires the old confirmation before an answer', async () => {
  server = await boot(tempBase())
  server.pi.projects.create('Atlas')
  const source = await server.session('Atlas')
  await change(source, add)
  const entries = confirmedDefaults(await recall())
  expect(entries).toEqual([{ id: expect.stringMatching(/^[\da-f-]{36}$/i), text: add.text }])
  const [{ id }] = entries
  const stale = await propose(await server.session('Atlas'), { action: 'remove', id })
  await change(source, { action: 'remove', id }, false)
  expect((await server.snapshot(stale.id)).view.dialogs).toEqual(stale.from.view.dialogs)
  await change(source, { action: 'replace', id, text: replacement })
  await expectExpired(stale, 'Project default changed or was removed. Confirmation expired. No changes made here.')
  const updated = await recall()
  expect(updated).toContain(replacement)
  expect(updated).not.toContain(add.text)
  const [{ id: updatedId }] = confirmedDefaults(updated)
  expect(updatedId).toMatch(/^[\da-f-]{36}$/i)
  expect(updatedId).not.toBe(id)
  const pending = await propose(await server.session('Atlas'), { action: 'replace', id: updatedId, text: '预算优先', language: 'zh' })
  await change(source, { action: 'remove', id: updatedId })
  await expectExpired(pending, '项目偏好已更改或移除。确认已失效，本次未修改。')
  const removed = await recall()
  expect(removed).not.toContain(replacement)
  expect(removed).not.toContain('Confirmed project defaults:')
}, 30_000)

test('a conflicting write leaves another confirmation open, but sharing that chat prevents a late write', async () => {
  server = await boot(tempBase())
  server.pi.projects.create('Atlas')
  const source = await server.session('Atlas')
  await change(source, add)
  const [original] = confirmedDefaults(await recall())
  const conflict = await propose(await server.session('Atlas'), { action: 'replace', id: original.id, text: replacement })
  const pending = await propose(await server.session('Atlas'), { action: 'remove', id: original.id })
  const expectRefused = async ({ id, path, from }: typeof pending) => {
    expect((await server.call('POST', path, { confirmed: true })).status).toBe(200)
    const { view } = await follow(server, id, settled, { from })
    const result = view.messages.find(message => message.role === 'toolResult')
    expect(result).toMatchObject({ toolName: 'project_default', isError: true, content: [{ type: 'text', text: expect.stringContaining('defaults changed') }] })
    expect(result?.details).not.toBe('project-default-expired')
  }

  await change(source, { ...add, text: replacement })
  await expectRefused(conflict)
  expect((await server.snapshot(pending.id)).view.dialogs).toEqual(pending.from.view.dialogs)
  const entries = confirmedDefaults(await recall())
  expect(entries).toEqual([original, { id: expect.any(String), text: replacement }])

  expect((await server.call('PATCH', paths.session(pending.id), { shared: true })).status).toBe(200)
  const shared = async () => {
    const response = await server.api.request(paths.sharedSession(pending.id))
    expect(response.status).toBe(200)
    return response.text()
  }
  const before = await shared()
  const winner = '周报先写预算'
  await change(source, { action: 'replace', id: original.id, text: winner })
  expect(await shared()).toBe(before)
  expect((await server.snapshot(pending.id)).view.dialogs).toEqual(pending.from.view.dialogs)
  await expectRefused(pending)
  const after = await shared()
  expect(after).not.toContain(winner)
  expect(after).not.toContain(source)
  expect(after).not.toContain('project-default-expired')
  expect(confirmedDefaults(await recall())).toEqual([{ id: expect.not.stringMatching(original.id), text: winner }, entries[1]])
}, 30_000)

test('racing confirmations have one winner without closing another entry or project', async () => {
  server = await boot(tempBase())
  server.pi.projects.create('Atlas')
  server.pi.projects.create('Other')
  const source = await server.session('Atlas')
  await change(source, add)
  await change(source, { ...add, text: '使用公制' })
  await change(await server.session('Other'), add)
  const [{ id }, second] = confirmedDefaults(await recall())
  const [other] = confirmedDefaults(await recall('Other'))
  const unrelated = [
    await propose(await server.session('Atlas'), { action: 'remove', id: second.id }),
    await propose(await server.session('Other'), { action: 'remove', id: other.id }),
  ]
  const proposals = [replacement, '周报先写预算']
  const pending = await Promise.all(proposals.map(async text => propose(await server.session('Atlas'), { action: 'replace', id, text })))
  const answers = await Promise.all(pending.map(({ path }) => server.call('POST', path, { confirmed: true })))
  const results = await Promise.all(pending.map(async ({ id, from }) => {
    const { view } = await follow(server, id, settled, { from })
    return view.messages.find(message => message.role === 'toolResult')
  }))
  const winner = results.findIndex(result => result?.isError === false)
  expect(winner).not.toBe(-1)
  expect(answers[winner].status).toBe(200)
  expect([200, 404]).toContain(answers[1 - winner].status)
  expect(results[1 - winner]).toMatchObject({ isError: true, details: 'project-default-expired' })
  expect(confirmedDefaults(await recall())).toEqual([{ id: expect.not.stringMatching(id), text: proposals[winner] }, second])
  for (const { id, from, path } of unrelated) {
    expect((await server.snapshot(id)).view.dialogs).toEqual(from.view.dialogs)
    expect((await server.call('POST', path, { cancelled: true })).status).toBe(200)
    expect(assistantText((await follow(server, id, settled, { from })).view)).toContain('Not confirmed')
  }
  expect(confirmedDefaults(await recall('Other'))).toEqual([other])
}, 30_000)
