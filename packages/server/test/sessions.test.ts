import { afterEach, describe, expect, test } from 'bun:test'
import { applyRecord, parseCursor } from '@bangent/protocol';
import type { AttachmentAnswer, ChoicesAnswer, CommandsAnswer, ForkPoints, ModelsAnswer, PiStateInfo, ProjectAnswer, ProjectList, SessionAnswer, SessionListEvent, SessionListPage, SessionRecord } from '@bangent/protocol';
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { agentDirOf, assistantText, boot, cleanup, follow, frames, parseTestBody, projectsOf, put, settled, tempBase } from './helpers';
import type { Booted } from './helpers';

const servers: Array<Booted> = []

async function start(base = tempBase(), options: Parameters<typeof boot>[1] = {}): Promise<Booted> {
  const server = await boot(base, options)
  servers.push(server)
  return server
}

afterEach(async () => {
  for (const server of servers.splice(0)) {await server.close()}
  cleanup()
})

const until = (ms: number) => Bun.sleep(ms)

const users = (snapshot: { view: { messages: Array<{ role: string }> } }) => snapshot.view.messages.filter((message) => message.role === 'user')

async function eventually<T>(what: string, check: () => Promise<T | undefined> | T | undefined, timeoutMs = 15_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await check()
    if (value !== undefined && value !== false) {return value}
    if (Date.now() > deadline) {throw new Error(`timed out waiting for ${what}`)}
    await until(50)
  }
}

describe('a session is the CLI in a project directory', () => {
  test('a prompt streams Pi\'s answer, titles the session, and its tools work in the project itself', async () => {
    const server = await start()
    const id = await server.session()
    const snapshot = await server.snapshot(id)
    expect(snapshot.view.host.status).toBe('running')
    expect(snapshot.session).toMatchObject({ id, project: '.', cwd: projectsOf(server.base) })
    expect(await server.prompt(id, "Write a file. [[bash: printf 'written by pi' > made.txt && echo done]]")).toEqual({ status: 200, body: { disposition: 'started' } })
    const { view } = await follow(server, id, settled, { from: snapshot })
    expect(readFileSync(join(projectsOf(server.base), 'made.txt'), 'utf8')).toBe('written by pi')
    expect(view.messages.map((message) => message.role).filter((role) => role !== 'system')).toEqual(['user', 'assistant', 'toolResult', 'assistant'])
    expect(assistantText(view)).toContain('Tool said: done')
    const list = await server.call<SessionListPage>('GET', '/api/sessions')
    expect(list.body.sessions).toEqual([expect.objectContaining({ id, title: "Write a file. [[bash: printf 'written by pi'…", hasMessages: true, running: false })])
  }, 30_000)

  test('archiving and restoring keep the same session and draft', async () => {
    const server = await start()
    const id = await server.session()
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    server.store.forOwner(server.ownerId).prompted(id, 'archive me')
    const path = `/api/sessions/${id}`
    expect((await server.call('PUT', `${path}/draft`, { draft: 'keep this' })).status).toBe(200)
    for (const archived of [true, false]) {
      expect((await server.call('PATCH', path, { archived })).status).toBe(200)
      const list = await server.call<SessionListPage>('GET', `/api/sessions${archived ? '?archived=1' : ''}`)
      expect(list.body.sessions.map((row) => [row.id, !!row.archived])).toEqual([[id, archived]])
      expect(list.body.archivedCount).toBe(archived ? 1 : 0)
      expect((await server.snapshot(id)).draft).toBe('keep this')
    }
  })

  test('a run is not tied to a connection: it goes on with no one watching, and the next look sees all of it', async () => {
    const server = await start()
    const id = await server.session()
    const snapshot = await server.snapshot(id)
    await server.prompt(id, 'Take your time. [[slow]]')
    const abort = new AbortController()
    let seen = 0
    for await (const _frame of frames(await server.events(id, snapshot.cursor!, abort.signal))) {
      if (++seen === 8) {break}
    }
    abort.abort()
    const done = await eventually('the run to end unwatched', async () => {
      const next = await server.snapshot(id)
      return next.view.running ? undefined : next
    })
    expect(assistantText(done.view)).toContain('w59')
    expect(assistantText(done.view)).not.toContain('\n')
  }, 30_000)

  test('a slow start keeps the first delta private and becomes readable on the second, before Stop', async () => {
    const server = await start()
    const id = await server.session()
    const from = await server.snapshot(id)
    await server.prompt(id, 'Hello [[slow-start]]')
    const updates: Array<{ waiting: boolean; delta: string }> = []
    const first = await follow(server, id, (view, record) => {
      if (record.type !== 'message_update' || record.assistantMessageEvent.type !== 'text_delta') {return false}
      updates.push({ waiting: view.awaitingResponse, delta: record.assistantMessageEvent.delta })
      return updates.length === 2
    }, { from })
    expect(updates).toEqual([{ waiting: true, delta: '' }, { waiting: false, delta: 'w0\nw1 ' }])
    expect(first.view).toMatchObject({ running: true, streaming: { content: [{ text: 'w0\nw1 ' }] } })
    expect((await server.call('POST', `/api/sessions/${id}/abort`, {})).body).toEqual({ ok: true })
    const stopped = await follow(server, id, settled, { from: { ...from, view: first.view, cursor: first.last } })
    expect(stopped.view.messages.at(-1)).toMatchObject({ role: 'assistant', stopReason: 'aborted' })
  }, 30_000)

  test('a client that comes back with its last event id continues where it was, without a gap or a repeat', async () => {
    const server = await start()
    const id = await server.session()
    const snapshot = await server.snapshot(id)
    await server.prompt(id, 'Stream please. [[slow]]')
    const first = await follow(server, id, (view) => (view.streaming?.content[0]?.type === 'text' ? view.streaming.content[0].text : '').includes('w5 '), { from: snapshot })
    const resumed = await follow(server, id, settled, { from: { ...snapshot, view: first.view, cursor: first.last } })
    const fresh = await server.snapshot(id)
    expect(resumed.view.messages).toEqual(fresh.view.messages)
    expect(assistantText(resumed.view)).toBe(assistantText(fresh.view))
  }, 30_000)

  test('a cursor from another Pi, or one no longer buffered, answers reset', async () => {
    const server = await start()
    const id = await server.session()
    const { cursor } = await server.snapshot(id)
    const stale = `${'f'.repeat(32)}:${parseCursor(cursor!)!.seq}`
    const records: Array<SessionRecord> = []
    for await (const frame of frames(await server.events(id, stale))) {records.push(frame.record)}
    expect(records).toEqual([{ type: 'bangent_reset' }])
    expect((await server.request('GET', `/api/sessions/${id}/events?cursor=nonsense`)).status).toBe(400)
  }, 30_000)

  test('Stop aborts the run; Pi stays up for the next prompt', async () => {
    const server = await start()
    const id = await server.session()
    const snapshot = await server.snapshot(id)
    await server.prompt(id, 'Long one. [[slow]]')
    const following = follow(server, id, settled, { from: snapshot })
    await until(400)
    expect((await server.call('POST', `/api/sessions/${id}/abort`)).body).toEqual({ ok: true })
    const { records, view } = await following
    expect(records.at(-1)).toEqual({ type: 'agent_settled', aborted: true })
    expect((await page(server, '')).sessions[0].result).toBeUndefined()
    expect(view.messages.at(-1)).toMatchObject({ role: 'assistant', stopReason: 'aborted' })
    await server.prompt(id, 'Still there?')
    const again = await follow(server, id, settled)
    expect(assistantText(again.view)).toContain('ack: Still there?')
  }, 30_000)

  test('a prompt whose request id arrives twice is prompted once, and a new id still goes through', async () => {
    const server = await start()
    const id = await server.session()
    const snapshot = await server.snapshot(id)
    const retry = { requestId: 'lost-answer' }
    expect(await server.prompt(id, 'only once', retry)).toEqual({ status: 200, body: { disposition: 'started' } })
    const { view } = await follow(server, id, settled, { from: snapshot })
    expect(view.messages.filter((message) => message.role === 'user')).toHaveLength(1)

    // The answer was lost: the page retries it, and Pi must not see the prompt again.
    expect(await server.prompt(id, 'only once', retry)).toEqual({ status: 200, body: { disposition: 'started' } })
    const afterRetry = await server.snapshot(id)
    expect(afterRetry.view.messages.filter((message) => message.role === 'user')).toHaveLength(1)
    expect(afterRetry.view.running).toBe(false)

    // Two deliveries that arrive together share the one prompt too.
    const both = { requestId: 'both-at-once' }
    const [first, second] = await Promise.all([server.prompt(id, 'together', both), server.prompt(id, 'together', both)])
    expect(first).toEqual({ status: 200, body: { disposition: 'started' } })
    expect(second).toEqual(first)
    await follow(server, id, settled)
    expect((await server.snapshot(id)).view.messages.filter((message) => message.role === 'user')).toHaveLength(2)

    // A different submission is a different prompt, even with the same text.
    await server.prompt(id, 'only once', { requestId: 'new-submission' })
    await follow(server, id, settled)
    expect((await server.snapshot(id)).view.messages.filter((message) => message.role === 'user')).toHaveLength(3)
  }, 30_000)

  test('a request id outlives its live session: after an idle close and after a restart, a repeat is answered, not prompted', async () => {
    const base = tempBase()
    const kept = { requestId: 'kept-across-hosts' }
    const first = await start(base)
    const id = await first.session()
    expect(await first.prompt(id, 'only once', kept)).toEqual({ status: 200, body: { disposition: 'started' } })
    await follow(first, id, settled)

    await first.pi.hosts.stop(id)
    expect(await first.prompt(id, 'only once', kept)).toEqual({ status: 200, body: { disposition: 'started' } })
    const reopened = await first.snapshot(id)
    expect(users(reopened)).toHaveLength(1)
    expect(reopened.view.promptReceipts).toEqual(['kept-across-hosts'])
    await first.close()

    const second = await start(base)
    const restarted = await second.snapshot(id)
    expect(restarted.view.promptReceipts).toEqual(['kept-across-hosts'])
    expect(await second.prompt(id, 'only once', kept)).toEqual({ status: 200, body: { disposition: 'started' } })
    expect(users(await second.snapshot(id))).toHaveLength(1)
  }, 40_000)

  test('a `!` command whose request id arrives twice runs once, and its receipt survives a restart', async () => {
    const base = tempBase()
    const first = await start(base)
    const id = await first.session()
    await first.prompt(id, 'a message, so the session file is written')
    await follow(first, id, settled)
    const snapshot = await first.snapshot(id)
    const once = { command: 'echo once', requestId: 'bash-once' }
    expect((await first.call('POST', `/api/sessions/${id}/bash`, once)).status).toBe(202)
    const { view } = await follow(first, id, (_view, record) => record.type === 'bangent_bash' && record.done, { from: snapshot })
    expect(view.promptReceipts).toContain('bash-once')
    expect((await first.call('POST', `/api/sessions/${id}/bash`, once)).status).toBe(202)
    expect((await first.snapshot(id)).view.bash).toBeNull()
    await first.close()

    const second = await start(base)
    expect((await second.call('POST', `/api/sessions/${id}/bash`, once)).status).toBe(202)
    const after = await second.snapshot(id)
    expect(after.view.bash).toBeNull()
    expect(after.view.promptReceipts).toContain('bash-once')
    expect(after.view.messages.filter((message) => message.role === 'bashExecution')).toHaveLength(1)
  }, 40_000)

  test('a `!` command runs in the project, streams its output, and joins the conversation', async () => {
    const server = await start()
    const id = await server.session()
    const snapshot = await server.snapshot(id)
    expect((await server.call('POST', `/api/sessions/${id}/bash`, { command: 'pwd && echo from-bang' })).status).toBe(202)
    const { view } = await follow(server, id, (_view, record) => record.type === 'bangent_bash' && record.done, { from: snapshot })
    expect(view.messages.at(-1)).toMatchObject({ role: 'bashExecution', command: 'pwd && echo from-bang', output: `${projectsOf(server.base)}\nfrom-bang\n`, exitCode: 0 })
    expect(view.bash).toBeNull()
  }, 30_000)

  test("an extension's dialog reaches the page, the answer reaches the extension, and the dialog closes", async () => {
    const base = tempBase()
    put(
      join(agentDirOf(base), 'extensions', 'ask.ts'),
      `export default function (pi) {
        pi.registerCommand('ask', { description: 'Ask which colour', handler: async (_args, ctx) => {
          const colour = await ctx.ui.select('Which colour?', ['red', 'blue'])
          ctx.ui.notify('picked ' + colour, 'info')
        } })
      }`,
    )
    const server = await start(base)
    const id = await server.session()
    const snapshot = await server.snapshot(id)
    const commands = await server.call<CommandsAnswer>('GET', `/api/sessions/${id}/commands`)
    expect(commands.body.commands).toContainEqual({ name: 'ask', description: 'Ask which colour', source: 'extension' })
    const sent = server.prompt(id, '/ask')
    const asked = await follow(server, id, (view) => view.dialogs.length > 0, { from: snapshot })
    const dialog = asked.view.dialogs[0]
    expect((await page(server, '')).sessions[0].waiting).toBe(true)
    expect(dialog).toMatchObject({ method: 'select', title: 'Which colour?', options: ['red', 'blue'] })
    expect((await server.call('POST', `/api/sessions/${id}/ui/${dialog.id}`, { value: 'blue' })).body).toEqual({ ok: true })
    const answered = await follow(server, id, (view) => view.notices.some((notice) => notice.message === 'picked blue'), { from: { ...snapshot, view: asked.view, cursor: asked.last } })
    expect(answered.view.dialogs).toEqual([])
    expect((await page(server, '')).sessions[0].waiting).toBeUndefined()
    expect((await sent).body).toEqual({ disposition: 'handled' })
    expect((await server.call('POST', `/api/sessions/${id}/ui/${dialog.id}`, { value: 'red' })).status).toBe(404)
  }, 30_000)

  test('models, thinking levels and prompt templates come from Pi; a model switch is Pi\'s', async () => {
    const base = tempBase()
    put(join(agentDirOf(base), 'prompts', 'review.md'), '---\ndescription: Review the diff\n---\nReview the current diff.')
    const server = await start(base)
    const id = await server.session()
    const models = await server.call<ModelsAnswer>('GET', `/api/sessions/${id}/models`)
    expect(models.body.models).toContainEqual({ provider: 'fake', id: 'fake-1', name: 'Fake 1', contextWindow: 128_000, thinkingLevels: ['off'], thinkingLevel: 'off' })
    expect(models.body.thinkingLevels).toContain('off')
    expect((await server.call<CommandsAnswer>('GET', `/api/sessions/${id}/commands`)).body.commands).toContainEqual({ name: 'review', description: 'Review the diff', source: 'prompt' })
    const choices = await server.call<ChoicesAnswer>('GET', `/api/sessions/${id}/choices`)
    expect(choices.body.models).toEqual(models.body.models)
    expect(choices.body.commands).toContainEqual({ name: 'review', description: 'Review the diff', source: 'prompt' })
    const switched = await server.call<{ state: PiStateInfo }>('POST', `/api/sessions/${id}/model`, { provider: 'fake', id: 'fake-1', thinking: 'off' })
    expect(switched.body.state.thinkingLevel).toBe('off')
    expect(switched.body.state.thinkingLevels).toEqual(models.body.thinkingLevels)
    expect((await server.call('POST', `/api/sessions/${id}/model`, { provider: 'fake', id: 'fake-1', thinking: 'unsupported' })).status).toBe(409)
    expect(switched.body.state.model).toEqual({ provider: 'fake', id: 'fake-1' })
    expect((await server.call('POST', `/api/sessions/${id}/model`, { provider: 'nope', id: 'missing' })).status).toBe(409)
  }, 30_000)
})

describe('sessions outlive their Pi', () => {
  test('a restarted server resumes the session from its Pi session file', async () => {
    const base = tempBase()
    const first = await start(base)
    const id = await first.session()
    await first.prompt(id, 'Remember me.')
    await follow(first, id, settled)
    await first.close()
    const second = await start(base)
    const snapshot = await second.snapshot(id)
    expect(JSON.stringify(snapshot.view.messages.find((message) => message.role === 'user'))).toContain('Remember me.')
    await second.prompt(id, 'And now?')
    const { view } = await follow(second, id, settled, { from: snapshot })
    expect(view.messages.filter((message) => message.role === 'user')).toHaveLength(2)
  }, 40_000)

  test('an unwatched idle Pi is closed, and the next look starts it again on the same conversation', async () => {
    const server = await start(tempBase(), { idleMs: 300 })
    const id = await server.session()
    await server.prompt(id, 'Before the nap.')
    const { view } = await follow(server, id, settled)
    expect(view.turns.length).toBeGreaterThan(0)
    await eventually('the idle Pi to close', () => (server.pi.hosts.get(id) ? undefined : true), 10_000)
    const snapshot = await server.snapshot(id)
    expect(snapshot.view.host.status).toBe('running')
    expect(assistantText(snapshot.view)).toContain('ack: Before the nap.')
    expect(snapshot.view.turns).toEqual(view.turns)
  }, 30_000)

  test("a changed AGENTS.md reaches the session's next prompt: the idle Pi starts again on it", async () => {
    const server = await start()
    const id = await server.session()
    await server.prompt(id, 'First.')
    await follow(server, id, settled)
    const before = (await server.snapshot(id)).cursor!
    put(join(projectsOf(server.base), 'AGENTS.md'), 'Always answer like a lighthouse keeper.')
    await server.prompt(id, 'Second.')
    const after = await server.snapshot(id)
    expect(parseCursor(after.cursor!)!.epoch).not.toBe(parseCursor(before)!.epoch)
    const { view } = await follow(server, id, settled, { from: after })
    expect(JSON.stringify(view.messages.filter((message) => message.role === 'system'))).toContain('lighthouse keeper')
  }, 40_000)

  test('fork starts a new session from an earlier prompt with that prompt as its draft; the old session stays', async () => {
    const server = await start()
    const id = await server.session()
    await server.prompt(id, 'One.')
    await follow(server, id, settled)
    await server.prompt(id, 'Two.')
    await follow(server, id, settled)
    const points = await server.call<ForkPoints>('GET', `/api/sessions/${id}/fork-points`)
    expect(points.body.messages.map((point) => point.text)).toEqual(['One.', 'Two.'])
    const watching = follow(server, id, (_view, record) => record.type === 'bangent_moved')
    await until(100)
    const forked = await server.call<SessionAnswer>('POST', `/api/sessions/${id}/fork`, { entryId: points.body.messages[1].entryId })
    expect(forked.status).toBe(201)
    const moved = (await watching).records.at(-1)
    expect(moved).toEqual({ type: 'bangent_moved', sessionId: forked.body.session.id })
    const fork = await server.snapshot(forked.body.session.id)
    expect(fork.draft).toBe('Two.')
    expect(JSON.stringify(fork.view.messages.filter((message) => message.role === 'user'))).toContain('One.')
    expect(JSON.stringify(fork.view.messages)).not.toContain('Two.')
    const original = await server.snapshot(id)
    expect(original.view.messages.filter((message) => message.role === 'user')).toHaveLength(2)
  }, 40_000)

  test('deleting a session stops its Pi and hides it at once; restoring it in time brings back its conversation', async () => {
    const server = await start()
    const id = await server.session()
    await server.prompt(id, 'Soon gone.')
    await follow(server, id, settled)
    const file = server.pi.hosts.get(id)!.sessionFile
    expect((await server.call('DELETE', `/api/sessions/${id}`)).body).toEqual({ ok: true })
    expect(server.pi.hosts.get(id)).toBeUndefined()
    expect((await server.call('GET', `/api/sessions/${id}`)).status).toBe(404)
    expect((await server.call<SessionListPage>('GET', '/api/sessions')).body.sessions.map((session) => session.id)).not.toContain(id)
    expect(existsSync(file)).toBe(true)

    const restored = await server.call<SessionAnswer>('POST', `/api/sessions/${id}/restore`)
    expect(restored.status).toBe(200)
    expect(restored.body.session.id).toBe(id)
    expect((await server.call<SessionListPage>('GET', '/api/sessions')).body.sessions.map((session) => session.id)).toContain(id)
    expect(JSON.stringify(users(await server.snapshot(id)))).toContain('Soon gone.')
    expect((await server.call('POST', `/api/sessions/${id}/restore`)).status).toBe(404)
  }, 30_000)

  test('deleting a running session ends its run; restoring brings back the conversation, not a run to resume', async () => {
    const server = await start()
    const id = await server.session()
    await server.prompt(id, 'Take a while. [[slow]]')
    await eventually('the run to be marked in flight', () => server.store.runsInFlight().some((run) => run.id === id) || undefined)
    expect((await server.call('DELETE', `/api/sessions/${id}`)).status).toBe(200)
    expect((await server.call('POST', `/api/sessions/${id}/restore`)).status).toBe(200)
    expect(server.store.runsInFlight().map((run) => run.id)).not.toContain(id)
    expect((await server.snapshot(id)).view.running).toBe(false)
  }, 30_000)

  test('a deleted session goes for good, transcript and all, when its restore window closes', async () => {
    const server = await start(tempBase(), { restoreWindowMs: 300 })
    const id = await server.session()
    await server.prompt(id, 'Gone for good.')
    await follow(server, id, settled)
    const file = server.pi.hosts.get(id)!.sessionFile
    expect((await server.call('DELETE', `/api/sessions/${id}`)).status).toBe(200)
    await eventually('the transcript to be removed', () => !existsSync(file) || undefined, 5000)
    expect((await server.call('POST', `/api/sessions/${id}/restore`)).status).toBe(404)
  }, 30_000)

  test('a restore window left open by a stopped server still closes after the restart', async () => {
    const base = tempBase()
    const first = await start(base, { restoreWindowMs: 60_000 })
    const id = await first.session()
    await first.prompt(id, 'Outlives the server.')
    await follow(first, id, settled)
    const file = first.pi.hosts.get(id)!.sessionFile
    expect((await first.call('DELETE', `/api/sessions/${id}`)).status).toBe(200)
    await first.close()
    expect(existsSync(file)).toBe(true)
    await start(base, { restoreWindowMs: 0 })
    await eventually('the transcript to be removed after the restart', () => !existsSync(file) || undefined, 5000)
  }, 30_000)
})

describe('projects', () => {
  test('a session works in a project directory under the workspace root; creating projects validates names and prevents duplicates', async () => {
    const base = tempBase()
    put(join(projectsOf(base), 'app', 'README.md'), '# app')
    put(join(projectsOf(base), 'app', 'src', 'main.ts'), '')
    put(join(projectsOf(base), '.hidden', 'x'), 'x')
    const server = await start(base)
    const listed = await server.call<ProjectList>('GET', '/api/projects')
    expect(listed.body.projects.map((project: { id: string }) => project.id)).toEqual(['app'])
    const id = await server.session('app')
    const snapshot = await server.snapshot(id)
    expect(snapshot.session).toMatchObject({ project: 'app', cwd: join(projectsOf(base), 'app') })
    expect((await server.call('GET', `/api/sessions/${id}/files?q=read`)).body).toEqual({ files: ['README.md'] })
    const files = `/api/sessions/${id}/files`
    expect((await server.call('GET', `${files}?dir=`)).body).toEqual({ entries: [{ kind: 'folder', name: 'src' }, { kind: 'file', name: 'README.md' }] })
    expect((await server.call('GET', `${files}?dir=src`)).body).toEqual({ entries: [{ kind: 'file', name: 'main.ts' }] })
    expect((await server.call('GET', `${files}?dir=..`)).status).toBe(400)
    for (const project of ['.', '..', '../x', 'missing', '.hidden', '/etc']) {expect((await server.call('POST', '/api/sessions', { project })).status).toBe(400)}

    const made = await server.call<ProjectAnswer>('POST', '/api/projects', { name: 'notes' })
    expect(made.status).toBe(201)
    expect(made.body.project).toMatchObject({ id: 'notes', name: 'notes', path: join(projectsOf(base), 'notes') })
    expect((await server.call<ProjectList>('GET', '/api/projects')).body.projects.map((project: { id: string }) => project.id)).toEqual(['app', 'notes'])
    expect((await server.call('POST', '/api/projects', { name: 'notes' })).status).toBe(409)
    for (const name of ['', '   ', '.', '..', '.hidden', 'a/b', String.raw`a\b`]) {expect((await server.call('POST', '/api/projects', { name })).status).toBe(400)}

    const moved = await server.call<SessionAnswer>('PATCH', `/api/sessions/${id}`, { project: 'notes' })
    expect(moved.status).toBe(200)
    expect(moved.body.session.project).toBe('notes')
    const movedSnap = await server.snapshot(id)
    expect(movedSnap.session).toMatchObject({ project: 'notes', cwd: join(projectsOf(base), 'notes') })
    await server.prompt(id, 'Where am I? [[bash: pwd]]')
    const afterPrompt = await follow(server, id, settled, { from: movedSnap })
    expect(assistantText(afterPrompt.view)).toContain(`Tool said: ${join(projectsOf(base), 'notes')}`)
    expect((await server.call('PATCH', `/api/sessions/${id}`, { project: 'app' })).status).toBe(409)
  }, 30_000)

  test("a project with its own Pi files asks for trust first, and the answer lands in Pi's trust.json", async () => {
    const base = tempBase()
    put(join(projectsOf(base), 'repo', '.pi', 'settings.json'), {})
    const server = await start(base)
    const id = await server.session('repo')
    const asked = await server.snapshot(id)
    expect(asked.trust).toEqual({ cwd: join(projectsOf(base), 'repo'), parent: projectsOf(base) })
    expect(asked.cursor).toBeNull()
    expect((await server.prompt(id, 'hi')).status).toBe(409)
    expect((await server.call('POST', `/api/sessions/${id}/trust`, { choice: 'distrust' })).body).toEqual({ ok: true })
    const started = await server.snapshot(id)
    expect(started.trust).toBeUndefined()
    expect(started.view.host.status).toBe('running')
    expect(JSON.parse(readFileSync(join(agentDirOf(base), 'trust.json'), 'utf8'))).toEqual({ [join(projectsOf(base), 'repo')]: false })
  }, 30_000)

  test('an image goes to Pi as an image; another file as its path, which Pi can read', async () => {
    const server = await start()
    const id = await server.session()
    const upload = async (name: string, type: string, bytes: Uint8Array<ArrayBuffer>) => {
      const form = new FormData()
      form.append('file', new File([bytes], name, { type }))
      const response = await server.app.fetch(new Request(`http://localhost/api/sessions/${id}/attachments`, { method: 'POST', body: form }))
      expect(response.status).toBe(201)
      return parseTestBody<AttachmentAnswer>(await response.text()).attachment.id
    }
    const png = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'))
    const image = await upload('dot.png', 'image/png', png)
    const notes = await upload('notes.txt', 'text/plain', new TextEncoder().encode('hello notes'))
    const snapshot = await server.snapshot(id)
    await server.prompt(id, 'Look.', { attachments: [image, notes] })
    const { view } = await follow(server, id, settled, { from: snapshot })
    const user = view.messages.find((message) => message.role === 'user')!
    expect(user.role === 'user' && Array.isArray(user.content) ? user.content.map((block) => block.type) : []).toEqual(['text', 'image'])
    expect(JSON.stringify(user)).toMatch(/\[Attached file notes\.txt: \/.+ \(text\/plain, 11 bytes\)\]/)
  }, 30_000)
})

describe('the view a client folds equals the view the server keeps', () => {
  test('snapshot plus every later record gives the next snapshot', async () => {
    const server = await start()
    const id = await server.session()
    const snapshot = await server.snapshot(id)
    await server.prompt(id, "Run it. [[bash: echo one && echo two]]")
    const { records } = await follow(server, id, settled, { from: snapshot })
    const folded = records.reduce(applyRecord, snapshot.view)
    expect(folded).toEqual((await server.snapshot(id)).view)
  }, 30_000)
})

/** A conversation per word, newest last: created and prompted without starting Pi, so a page is cheap to build. */
const fill = (server: Booted, cwd: string, words: ReadonlyArray<string>) => {
  const owner = server.store.forOwner(server.ownerId)
  return words.map((word) => {
    const row = owner.create({ cwd })
    owner.prompted(row.id, word)
    return row.id
  })
}
const page = async (server: Booted, query: string) => (await server.call<SessionListPage>('GET', `/api/sessions${query}`)).body

describe('the rail reads one page at a time', () => {
  test('pages continue after the cursor, newest first, and stop at the end', async () => {
    const server = await start()
    const project = server.pi.projects.create('paged')
    const ids = fill(server, project.path, ['alpha', 'bravo', 'charlie', 'delta', 'echo'])

    const first = await page(server, '?scope=paged&limit=2')
    expect(first.sessions.map((entry) => entry.id)).toEqual([ids[4], ids[3]])
    expect(first.nextCursor).not.toBeNull()
    expect(first.counts).toEqual({ paged: 5 })
    expect(first.archivedCount).toBe(0)

    const second = await page(server, `?scope=paged&limit=2&before=${encodeURIComponent(first.nextCursor!)}`)
    expect(second.sessions.map((entry) => entry.id)).toEqual([ids[2], ids[1]])

    const last = await page(server, `?scope=paged&limit=2&before=${encodeURIComponent(second.nextCursor!)}`)
    expect(last.sessions.map((entry) => entry.id)).toEqual([ids[0]])
    expect(last.nextCursor).toBeNull()
  })

  test('a search and the archive are pages too, and archived rows leave the live counts', async () => {
    const server = await start()
    const project = server.pi.projects.create('searched')
    const ids = fill(server, project.path, ['alpha', 'bravo', 'charlie'])

    expect((await page(server, '?scope=searched&q=brav')).sessions.map((entry) => entry.id)).toEqual([ids[1]])
    expect((await page(server, '?q=charl')).sessions.map((entry) => entry.id)).toEqual([ids[2]])

    await server.call('PATCH', `/api/sessions/${ids[0]}`, { archived: true })
    const live = await page(server, '?scope=searched')
    expect(live.sessions.map((entry) => entry.id)).toEqual([ids[2], ids[1]])
    expect(live.counts).toEqual({ searched: 2 })
    expect(live.archivedCount).toBe(1)
    const archived = await page(server, '?archived=1')
    expect(archived.sessions.map((entry) => entry.id)).toEqual([ids[0]])
    expect(archived.nextCursor).toBeNull()
  })

  test('a bad cursor, a bad limit and an unknown project are refused', async () => {
    const server = await start()
    expect((await server.call('GET', '/api/sessions?before=nonsense')).status).toBe(400)
    expect((await server.call('GET', '/api/sessions?limit=0')).status).toBe(400)
    expect((await server.call('GET', '/api/sessions?limit=101')).status).toBe(400)
    expect((await server.call('GET', '/api/sessions?scope=no-such-project')).status).toBe(400)
  })

  test('unread results survive restart, and an old device cannot clear a newer failure', async () => {
    const first = await start()
    const id = await first.session()
    const from = await first.snapshot(id)
    await first.prompt(id, 'first reply')
    const { view } = await follow(first, id, settled, { from })
    expect(view.resultId).toBeString()
    await first.close()

    const server = await start(first.base)
    const snapshot = await server.snapshot(id)
    expect(snapshot.view.resultId).toBe(view.resultId)
    expect((await page(server, '')).sessions[0].result).toEqual({ id: view.resultId!, outcome: 'reply' })
    await server.prompt(id, '[[http:400]]')
    const failed = await follow(server, id, settled, { from: snapshot })
    const resultId = failed.view.resultId
    expect(resultId).toBeString()
    expect(resultId).not.toEqual(view.resultId)
    const ack = (value: unknown) => server.call('POST', `/api/sessions/${id}/result/ack`, { resultId: value })
    expect((await ack(123)).status).toBe(400)
    expect((await ack(view.resultId)).status).toBe(204)
    expect(server.store.forOwner('another-owner').acknowledgeResult(id, resultId!)).toBe(false)
    const current = (await page(server, '')).sessions[0]
    expect(current.result).toEqual({ id: resultId!, outcome: 'error' })
    expect((await ack(resultId)).status).toBe(204)
    expect((await ack(resultId)).status).toBe(204)
    expect((await server.snapshot(id)).view.resultId).toBeUndefined()
    expect((await page(server, '')).sessions[0].updatedAt).toBe(current.updatedAt)
  }, 30_000)

  test('without a transcript connection the list stream delivers the result, then its acknowledgement', async () => {
    const server = await start()
    const id = await server.session()
    const response = await server.request('GET', '/api/sessions', undefined, { accept: 'text/event-stream' })
    const events = frames<SessionListEvent>(response)
    expect((await events.next()).value?.record).toEqual({ type: 'ready' })
    await server.prompt(id, 'private report')
    let delivered = false
    for await (const { record } of events) {
      if (record.type !== 'upsert' || record.session.id !== id) {continue}
      if (delivered && !record.session.result) {return}
      if (!record.session.result) {continue}
      expect(record.session.running).toBe(false)
      expect(record.session.result).toEqual({ id: expect.any(String), outcome: 'reply' })
      delivered = true
      await server.call('POST', `/api/sessions/${id}/result/ack`, { resultId: record.session.result.id })
    }
    throw new Error('Missing result or acknowledgement on the session list')
  }, 15_000)

  test('the stream says it listens first, then carries only what changed', async () => {
    const server = await start()
    const id = await server.session()
    const response = await server.app.fetch(new Request('http://localhost/api/sessions', { headers: { accept: 'text/event-stream' } }))
    const events = frames<SessionListEvent>(response)
    const first = await events[Symbol.asyncIterator]().next()
    expect(first.value?.record).toEqual({ type: 'ready' })
    await server.call('PATCH', `/api/sessions/${id}`, { title: 'Renamed in the rail' })
    for await (const frame of events) {
      const record = frame.record
      if (record.type === 'upsert' && record.session.id === id) {
        expect(record.session.title).toBe('Renamed in the rail')
        return
      }
    }
    throw new Error('the stream did not carry the rename')
  }, 15_000)
})
