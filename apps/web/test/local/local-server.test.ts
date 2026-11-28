import { afterAll, afterEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { UIMessageChunk } from 'ai'
import { requestedProvider, workspaceRoot } from '../../server/local/provider'
import { piArgv, piEnv, PiSessionStore, resolvePiCli } from '../../server/pi'
import { cleanup, tempBase } from '../runtime/helpers'
import { evidence, groupAlive, startFakeProvider, waitUntil, within, writeFakeAgent } from '../pi/helpers'
import { agentDirOf, boot, type Booted, chunkTypes, readChunks, textOfChunks } from './helpers'

const fake = startFakeProvider()
const booted: Booted[] = []
afterEach(async () => {
  for (const server of booted.splice(0)) await server.close()
  await cleanup()
})
afterAll(() => fake.stop())

async function start(base: string, options: Parameters<typeof boot>[1] = {}): Promise<Booted> {
  const server = await boot(base, options)
  booted.push(server)
  return server
}

/** A pi server whose agent directory has the fake provider in `models.json` and its model as the default. */
const startPi = (base: string) => {
  writeFakeAgent(agentDirOf(base), fake.url)
  return start(base, { env: { BANGENT_PROVIDER: 'pi' } })
}

const noModel = (base: string) => `no model is available: add a provider and its key in Settings or in ${join(agentDirOf(base), 'models.json')}`

type DataApproval = { type: 'data-approval'; data: { runId: string; requestId: string; approvalId: string; command: string } }
const isApproval = (chunk: UIMessageChunk): chunk is UIMessageChunk & DataApproval => chunk.type === 'data-approval'
const toolOutputs = (chunks: UIMessageChunk[]) => chunks.flatMap((c) => (c.type === 'tool-output-available' || c.type === 'tool-output-error' ? [c] : []))

async function hostPid(server: Booted, chatId: string): Promise<number> {
  const session = await server.local.pi!.session(chatId)
  return server.local.runtime!.executor.get(session!.host.run.info().executorRunId!)!.pid
}

describe('provider selection', () => {
  test('BANGENT_PROVIDER is fake by default or pi, anything else fails clearly, and a variable that Pi\'s files replaced stops the start naming them', async () => {
    expect(requestedProvider({})).toBe('fake')
    expect(requestedProvider({ BANGENT_PROVIDER: 'fake' })).toBe('fake')
    expect(requestedProvider({ BANGENT_PROVIDER: 'pi' })).toBe('pi')
    expect(() => requestedProvider({ BANGENT_PROVIDER: 'anthropic' })).toThrow('BANGENT_PROVIDER must be "fake" or "pi", got "anthropic".')
    const refused: Record<string, string> = {}
    for (const [name, value] of [
      ['BANGENT_PI', '1'],
      ['BANGENT_PI_MODEL', 'claude-opus-4-1'],
      ['BANGENT_PI_AGENT_DIR', '/home/u/.pi/agent'],
      ['BANGENT_PI_MODEL-empty', ''],
    ] as const) {
      const { base } = tempBase()
      refused[name] = await boot(base, { env: { BANGENT_PROVIDER: 'pi', [name.replace('-empty', '')]: value } }).then(
        async (server) => {
          await server.close()
          return 'started'
        },
        (error: Error) => error.message.replace(base, '<base>'),
      )
    }
    evidence('removed-variables', refused)
    expect(refused).toEqual({
      BANGENT_PI: 'BANGENT_PI is no longer read: use BANGENT_PROVIDER=fake|pi, then unset BANGENT_PI.',
      BANGENT_PI_MODEL: 'BANGENT_PI_MODEL is no longer read: choose the model in Settings, or set defaultProvider and defaultModel in <base>/data/agent/settings.json, then unset BANGENT_PI_MODEL.',
      BANGENT_PI_AGENT_DIR: "BANGENT_PI_AGENT_DIR is no longer read: Pi's agent directory is <base>/data/agent; copy the login's auth.json there, then unset BANGENT_PI_AGENT_DIR.",
      'BANGENT_PI_MODEL-empty': 'started',
    })
  })

  test('the workspace root defaults to the user data directory of the platform; an explicit root must be absolute', () => {
    const { base } = tempBase()
    const opts = (platform: NodeJS.Platform) => ({ platform, home: '/home/u' })
    expect(workspaceRoot({}, base, opts('linux'))).toEqual({ root: '/home/u/.local/share/bangent/workspaces', source: 'default' })
    expect(workspaceRoot({}, base, opts('darwin'))).toEqual({ root: '/home/u/Library/Application Support/bangent/workspaces', source: 'default' })
    expect(workspaceRoot({ LOCALAPPDATA: '/home/u/AppData/Local' }, base, opts('win32'))).toEqual({ root: '/home/u/AppData/Local/bangent/workspaces', source: 'default' })
    expect(workspaceRoot({ BANGENT_WORKSPACE_ROOT: '/tmp/ws/' }, base, opts('linux'))).toEqual({ root: '/tmp/ws', source: 'env' })
    expect(() => workspaceRoot({ BANGENT_WORKSPACE_ROOT: 'ws' }, base, opts('linux'))).toThrow('BANGENT_WORKSPACE_ROOT must be an absolute path, got "ws".')
  })

  test('the server refuses to start with a workspace root inside the Git repository that holds its working directory', async () => {
    const { base } = tempBase()
    const repo = join(base, 'repo')
    mkdirSync(join(repo, '.git'), { recursive: true })
    mkdirSync(join(repo, 'apps', 'web'), { recursive: true })
    const worktree = join(base, 'worktree')
    mkdirSync(worktree)
    writeFileSync(join(worktree, '.git'), `gitdir: ${repo}/.git/worktrees/w\n`)
    const errors: Record<string, string> = {}
    for (const [name, options] of [
      ['explicit', { cwd: join(repo, 'apps', 'web'), env: { BANGENT_WORKSPACE_ROOT: join(repo, '.data', 'workspaces') } }],
      ['default-in-repo-home', { cwd: join(repo, 'apps', 'web'), home: join(repo, 'home'), env: { BANGENT_WORKSPACE_ROOT: '' } }],
      ['worktree-file', { cwd: worktree, env: { BANGENT_WORKSPACE_ROOT: join(worktree, 'ws') } }],
    ] as const) {
      errors[name] = await boot(base, options).then(
        () => 'started',
        (error: Error) => error.message,
      )
    }
    const outside = await start(base, { cwd: join(repo, 'apps', 'web'), env: { BANGENT_WORKSPACE_ROOT: join(base, 'workspaces') } })
    evidence('workspace-inside-repo', errors)
    expect(errors.explicit).toBe(
      `The workspace root ${join(repo, '.data', 'workspaces')} (BANGENT_WORKSPACE_ROOT) is inside the Git repository ${repo}, which holds the server's working directory. Set BANGENT_WORKSPACE_ROOT to an absolute path outside it.`,
    )
    expect(errors['default-in-repo-home']).toStartWith(`The workspace root ${join(repo, 'home', '.local', 'share', 'bangent', 'workspaces')} (default) is inside the Git repository ${repo}`)
    expect(errors['worktree-file']).toContain(`is inside the Git repository ${worktree}`)
    expect(outside.local.config.workspaceRoot).toBe(join(base, 'workspaces'))
  })

  test("Pi starts on the agent directory with no provider or model flag, reads the standard files trusted but loads no extension or MCP, and its environment is the allowlist plus that directory", () => {
    const real = { extensions: [], offline: false }
    const argv = piArgv(resolvePiCli(), '/state', real, undefined, ['/workspace/.agents/skills'])
    expect(argv).not.toContain('--offline')
    expect(argv).not.toContain('--provider')
    expect(argv).not.toContain('--model')
    expect(argv).toEqual(expect.arrayContaining(['--approve', '--no-builtin-tools', '--no-extensions', '--no-mcp']))
    expect(argv).not.toContain('--no-skills')
    expect(argv).not.toContain('--no-context-files')
    expect(argv.slice(argv.indexOf('--skill'), argv.indexOf('--skill') + 2)).toEqual(['--skill', '/workspace/.agents/skills'])
    const env = piEnv('/state', '/data/agent', real)
    expect(Object.fromEntries(Object.entries(env).filter(([, value]) => value !== null))).toEqual({
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: '/state/home',
      TMPDIR: '/state/tmp',
      LANG: 'C.UTF-8',
      PI_CODING_AGENT_DIR: '/data/agent',
      PI_SKIP_VERSION_CHECK: '1',
      PI_TELEMETRY: '0',
    })
    for (const name of Object.keys(process.env).filter((key) => !['PATH', 'HOME', 'TMPDIR', 'LANG'].includes(key))) expect(env[name]).toBeNull()
    expect(piArgv(resolvePiCli(), '/state', fake.provider)).toContain('--offline')
    expect(piEnv('/state', '/data/agent', fake.provider).PI_OFFLINE).toBe('1')
  })

  test("GET /api/config: the default is fake; pi names the model Pi starts on and its files, and never a key", async () => {
    const results: Record<string, unknown> = {}
    const { base: fakeBase } = tempBase()
    const fakeServer = await start(fakeBase)
    const fakeConfig = await fakeServer.app.fetch(new Request('http://localhost/api/config'))
    const reply = await readChunks(await fakeServer.chat(fakeServer.sessions.create().id, 'hello config'))
    results.fake = { status: fakeConfig.status, body: await fakeConfig.json(), log: fakeServer.logs, reply: textOfChunks(reply.chunks) }

    const { base } = tempBase()
    const server = await startPi(base)
    const config = await server.app.fetch(new Request('http://localhost/api/config'))
    const body = await config.json()
    results.pi = { status: config.status, body, log: server.logs }

    const { base: rootBase } = tempBase()
    const defaults = await start(rootBase, { env: { BANGENT_WORKSPACE_ROOT: '' } })
    results['default-root'] = defaults.local.config
    evidence('config', results)
    expect(results.fake).toMatchObject({ status: 200, body: { provider: 'fake', requestedProvider: 'fake', status: 'ready' }, reply: 'You said: hello config' })
    expect(fakeServer.logs).toEqual([expect.stringMatching(/^bangent provider: fake \(requested=fake, effective=fake\); workspaces in /)])
    expect(body).toEqual({
      provider: 'pi',
      requestedProvider: 'pi',
      status: 'ready',
      model: 'fake/fake-1',
      agentDir: agentDirOf(base),
      workspaceRoot: join(base, 'workspaces'),
      workspaceRootSource: 'env',
    })
    expect(server.logs).toEqual([`bangent provider: pi (fake/fake-1) (requested=pi, effective=pi); Pi's files in ${agentDirOf(base)}; workspaces in ${join(base, 'workspaces')} (env)`])
    expect(JSON.stringify(results)).not.toContain('local-fake-not-a-secret')
    expect(defaults.local.config).toEqual({ provider: 'fake', requestedProvider: 'fake', status: 'ready', workspaceRoot: join(rootBase, 'home', '.local', 'share', 'bangent', 'workspaces'), workspaceRootSource: 'default' })
    await expect(boot(tempBase().base, { env: { BANGENT_PROVIDER: 'e2b' } })).rejects.toThrow('BANGENT_PROVIDER must be "fake" or "pi", got "e2b".')
  })

  test('explicit pi with no usable model never becomes fake: /api/config and the startup line say why, naming the file, and a chat streams it with no assistant text', async () => {
    const results: Record<string, unknown> = {}
    const secret = '[redacted]'
    for (const [name, files, reason] of [
      ['empty', {}, (base: string) => noModel(base)],
      ['not-json', { 'models.json': `{"providers": {"anthropic": {"apiKey": "${secret}"` }, (base: string) => `${join(agentDirOf(base), 'models.json')} is not valid JSON; fix it or remove it; ${noModel(base)}`],
      [
        'broken-entry',
        { 'models.json': JSON.stringify({ providers: { mine: { baseUrl: 'http://127.0.0.1:9/v1', apiKey: secret, models: [{ id: 'm1' }] } } }) },
        (base: string) => `models.json: Provider "mine": Provider mine, model m1: no "api" specified. Set at provider or model level; ${noModel(base)}`,
      ],
    ] as const) {
      const { base } = tempBase()
      mkdirSync(agentDirOf(base), { recursive: true })
      for (const [file, content] of Object.entries(files)) writeFileSync(join(agentDirOf(base), file), content)
      const server = await start(base, { env: { BANGENT_PROVIDER: 'pi' } })
      const config = await server.app.fetch(new Request('http://localhost/api/config'))
      const body = (await config.json()) as Record<string, unknown>
      const chat = await readChunks(await server.chat(server.sessions.create().id, 'hello'))
      results[name] = structuredClone({ config: [config.status, body], log: server.logs, chat: { status: chat.status, chunks: chat.chunks } })
      expect(body).toMatchObject({ provider: 'pi', requestedProvider: 'pi', status: 'needs-setup', error: reason(base) })
      expect(body).not.toHaveProperty('model')
      expect(server.logs).toHaveLength(1)
      expect(server.logs[0]).toStartWith(`bangent provider: pi has no model: ${reason(base)}; chat requests answer with this error (requested=pi, effective=pi);`)
      expect(chat.chunks).toEqual([{ type: 'error', errorText: `Pi has no model: ${reason(base)}` }])
    }
    evidence('pi-no-model', results)
    expect(JSON.stringify(results)).not.toContain(secret)
  })

  test("a Pi run that fails reaches the chat with Pi's own message, /api/config gains it, and a run that answers clears it", async () => {
    const { base } = tempBase()
    const server = await startPi(base)
    const failing = server.sessions.create()
    const modelError = await readChunks(await server.chat(failing.id, 'Fail. [[http:404]]'))
    const afterError = await (await server.app.fetch(new Request('http://localhost/api/config'))).json()
    const answered = await readChunks(await server.chat(failing.id, 'Say hello.'))
    const afterAnswer = await (await server.app.fetch(new Request('http://localhost/api/config'))).json()

    evidence('pi-run-failure', { modelError: { errors: modelError.chunks.filter((c) => c.type === 'error'), config: afterError }, afterAnswer })
    const modelErrorText = (modelError.chunks.find((c) => c.type === 'error') as { errorText: string }).errorText
    expect(modelErrorText).toContain('404')
    expect(afterError).toMatchObject({ provider: 'pi', status: 'ready', error: modelErrorText })
    expect(textOfChunks(answered.chunks)).toBe('ack: Say hello.')
    expect(afterAnswer).not.toHaveProperty('error')
  }, 60_000)
})

describe('Pi through the chat app', () => {
  test('streams text, then a bridge write and read whose results reach the stream, in the session workspace', async () => {
    const { base } = tempBase()
    const server = await startPi(base)
    const session = server.sessions.create()
    const hello = await readChunks(await server.chat(session.id, 'Say hello.'))
    const wrote = await readChunks(await server.chat(session.id, 'Save it. [[write: notes/hello.txt|hello from http]]'))
    const read = await readChunks(await server.chat(session.id, 'Read it back. [[read: notes/hello.txt]]'))
    const workspace = server.workspace(session.id)
    const message = [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }]
    const refused = await Promise.all([
      server.post('/api/chat', { messages: message }),
      server.post('/api/chat', { id: 'Not_A_Session', messages: message }),
      server.chat('session-unknown', 'hi'),
    ])
    const refusedBodies = await Promise.all(refused.map(async (r) => [r.status, ((await r.json()) as { error: { code: string } }).error.code]))
    expect(refusedBodies).toEqual([
      [400, 'invalid-session-id'],
      [400, 'invalid-session-id'],
      [404, 'session-not-found'],
    ])

    evidence('http-text', { status: hello.status, runId: hello.headers['x-run-id'], workspace: hello.headers['x-workspace'], parts: chunkTypes(hello.chunks), text: textOfChunks(hello.chunks) })
    evidence('http-tools', {
      write: { parts: chunkTypes(wrote.chunks), output: toolOutputs(wrote.chunks) },
      read: { parts: chunkTypes(read.chunks), output: toolOutputs(read.chunks), text: textOfChunks(read.chunks) },
      file: readFileSync(join(workspace, 'notes/hello.txt'), 'utf8'),
    })
    expect(hello.status).toBe(200)
    expect(hello.headers['x-workspace']).toBe(workspace)
    expect(textOfChunks(hello.chunks)).toBe('ack: Say hello.')
    expect(hello.chunks.at(-1)).toEqual({ type: 'finish', finishReason: 'stop' })
    expect(toolOutputs(wrote.chunks)).toMatchObject([{ type: 'tool-output-available' }])
    expect(JSON.stringify(toolOutputs(wrote.chunks))).toContain('Wrote 15 bytes to notes/hello.txt')
    expect(JSON.stringify(toolOutputs(read.chunks))).toContain('hello from http')
    expect(textOfChunks(read.chunks)).toContain('Tool said: hello from http')
    expect(readFileSync(join(workspace, 'notes/hello.txt'), 'utf8')).toBe('hello from http')
  }, 60_000)

  test('a writing bash streams data-approval; the answer endpoint runs it once, records it, and checkpoints around it', async () => {
    const { base } = tempBase()
    const server = await startPi(base)
    const session = server.sessions.create()
    const answers: { status: number; body: unknown }[] = []
    const response = await server.chat(session.id, 'Write it. [[argv: ["sh","-c","printf approved > approved.txt"]]]')
    const runId = response.headers.get('x-run-id')!
    const streamed = await within(
      'the approved run',
      30_000,
      readChunks(response, async (chunk) => {
        if (!isApproval(chunk)) return
        const answer = await server.post(`/api/chat/${runId}/approvals/${chunk.data.requestId}`, { confirmed: true })
        answers.push({ status: answer.status, body: await answer.json() })
        const again = await server.post(`/api/chat/${runId}/approvals/${chunk.data.requestId}`, { confirmed: true })
        answers.push({ status: again.status, body: await again.json() })
      }),
    )
    const approval = streamed.chunks.find(isApproval)!
    const history = await server.local.runtime!.workspace.history(session.id)

    evidence('http-approval', {
      approval: approval.data,
      answers,
      parts: chunkTypes(streamed.chunks),
      output: toolOutputs(streamed.chunks),
      audit: server.audit.map((e) => ({ event: e.event, detail: e.detail })),
      checkpoints: history.map((h) => [h.seq, h.kind, h.reason]),
      file: readFileSync(join(server.workspace(session.id), 'approved.txt'), 'utf8'),
    })
    expect(approval.data).toMatchObject({ runId, command: "sh -c 'printf approved > approved.txt'" })
    expect(answers).toEqual([
      { status: 200, body: { ok: true } },
      { status: 404, body: { error: expect.objectContaining({ code: 'approval-not-found' }) } },
    ])
    expect(toolOutputs(streamed.chunks)).toMatchObject([{ type: 'tool-output-available' }])
    expect(server.audit.map((e) => e.event)).toEqual(['pending', 'approved'])
    expect(history.filter((h) => h.kind === 'checkpoint').length).toBeGreaterThanOrEqual(3)
    expect(readFileSync(join(server.workspace(session.id), 'approved.txt'), 'utf8')).toBe('approved')
  }, 60_000)

  test('POST /api/chat/:runId/stop ends the run, finishes its stream and leaves no Pi process; the next prompt resumes the same Pi session', async () => {
    const { base } = tempBase()
    const server = await startPi(base)
    const session = server.sessions.create()
    const response = await server.chat(session.id, 'Count slowly. [[slow]]')
    const runId = response.headers.get('x-run-id')!
    let pid = 0
    let stop: { status: number; body: unknown } | undefined
    const streamed = await within(
      'the stopped stream to end',
      20_000,
      readChunks(response, async (chunk) => {
        if (chunk.type !== 'text-delta' || stop) return
        pid = await hostPid(server, session.id)
        const answer = await server.post(`/api/chat/${runId}/stop`, {})
        stop = { status: answer.status, body: await answer.json() }
      }),
    )
    const aliveAfterStop = groupAlive(pid)
    const againResponse = await server.post(`/api/chat/${runId}/stop`, {})
    const again = { status: againResponse.status, body: await againResponse.json() }
    const unknown = await server.post('/api/chat/no-such-run/stop', {})
    const piSessionId = new PiSessionStore({ path: join(base, 'data', 'bangent.sqlite') })
    const storedBefore = piSessionId.get(session.id)
    const next = await readChunks(await server.chat(session.id, 'Still there?'))
    const resumed = (await server.local.pi!.session(session.id))!
    const storedAfter = piSessionId.get(session.id)
    piSessionId.close()

    evidence('http-stop', {
      stop,
      again,
      unknown: [unknown.status, await unknown.json()],
      parts: chunkTypes(streamed.chunks),
      last: streamed.chunks.at(-1),
      pid,
      groupAliveAfterStop: aliveAfterStop,
      next: { text: textOfChunks(next.chunks), resumed: resumed.resumed, piSession: [storedBefore, storedAfter, resumed.state.sessionId] },
    })
    expect(stop).toEqual({ status: 200, body: { ok: true, stopped: true } })
    expect(streamed.chunks.at(-1)).toEqual({ type: 'finish', finishReason: 'interrupted' })
    expect(textOfChunks(streamed.chunks).split(' ').length).toBeLessThan(30)
    expect(aliveAfterStop).toBe(false)
    expect(again).toEqual({ status: 200, body: { ok: true, stopped: false } })
    expect(unknown.status).toBe(404)
    expect(textOfChunks(next.chunks)).toBe('ack: Still there?')
    expect(resumed.resumed).toBe(true)
    expect(resumed.state.sessionId).toBe(storedBefore!)
  }, 60_000)

  test("the browser's stop, an aborted POST stream, stops the run too, even while it waits on an approval; nothing of it runs", async () => {
    const { base } = tempBase()
    const server = await startPi(base)
    const session = server.sessions.create()
    const results: Record<string, unknown> = {}
    for (const [name, prompt, at] of [
      ['streaming', 'Count slowly. [[slow]]', 'text-delta'],
      ['awaiting-approval', 'Touch it. [[argv: ["touch","never.txt"]]]', 'data-approval'],
    ] as const) {
      const response = await server.chat(session.id, prompt)
      const runId = response.headers.get('x-run-id')!
      let pid = 0
      const head = await within(at, 20_000, readChunks(response, async (chunk) => {
        if (chunk.type !== at) return false
        pid = await hostPid(server, session.id)
        return true
      }))
      await waitUntil('the run to finish', () => !groupAlive(pid) && server.store.lastSeq(runId) > head.chunks.length, 15_000)
      const replay = await readChunks(await server.app.fetch(new Request(`http://localhost/api/chat/${runId}`)))
      results[name] = { headParts: chunkTypes(head.chunks), replayLast: replay.chunks.at(-1), pid, groupAlive: groupAlive(pid) }
      expect(replay.chunks.at(-1)).toEqual({ type: 'finish', finishReason: 'interrupted' })
    }
    results.audit = server.audit.map((e) => ({ event: e.event, detail: e.detail }))
    results.workspace = readdirSync(server.workspace(session.id))
    evidence('http-abort', results)
    expect(existsSync(join(server.workspace(session.id), 'never.txt'))).toBe(false)
    expect(server.audit.map((e) => e.event)).not.toContain('approved')
  }, 60_000)
})

describe('one workspace per chat session, across a restart', () => {
  test('two sessions get distinct workspaces; after a restart the same session resumes its Pi session and finds its file, and a new session gets a new one', async () => {
    const { base } = tempBase()
    const first = await startPi(base)
    const a = first.sessions.create()
    const b = first.sessions.create()
    const wroteA = await readChunks(await first.chat(a.id, 'Save. [[write: notes.txt|from session a]]'))
    const wroteB = await readChunks(await first.chat(b.id, 'Save. [[write: notes.txt|from session b]]'))
    const piA = (await first.local.pi!.session(a.id))!.state.sessionId
    const piB = (await first.local.pi!.session(b.id))!.state.sessionId
    const pidA = await hostPid(first, a.id)
    await first.close()
    const aliveAfterClose = groupAlive(pidA)

    const second = await startPi(base)
    const read = await readChunks(await second.chat(a.id, 'Read. [[read: notes.txt]]'))
    const reopened = (await second.local.pi!.session(a.id))!
    const transcript = await reopened.host.rpc.messages()
    const c = second.sessions.create()
    const wroteC = await readChunks(await second.chat(c.id, 'Hi.'))
    const piC = (await second.local.pi!.session(c.id))!.state.sessionId
    const layersDir = join(base, 'data', 'layers')
    const workspaces = readdirSync(layersDir).filter((name) => existsSync(join(layersDir, name, 'upper'))).sort()
    const mainEntries = readdirSync(second.main)

    evidence('http-restart', {
      before: { a: { workspace: wroteA.headers['x-workspace'], pi: piA }, b: { workspace: wroteB.headers['x-workspace'], pi: piB }, pidAAliveAfterClose: aliveAfterClose },
      after: {
        status: read.status,
        workspace: read.headers['x-workspace'],
        output: toolOutputs(read.chunks),
        text: textOfChunks(read.chunks),
        resumed: reopened.resumed,
        pi: reopened.state.sessionId,
        transcriptUserTexts: transcript.filter((m) => m.role === 'user').length,
      },
      newSession: { workspace: wroteC.headers['x-workspace'], pi: piC },
      workspaces,
      mainEntries,
      files: { a: readFileSync(join(first.workspace(a.id), 'notes.txt'), 'utf8'), b: readFileSync(join(first.workspace(b.id), 'notes.txt'), 'utf8') },
    })
    expect(wroteA.headers['x-workspace']).toBe(first.workspace(a.id))
    expect(wroteB.headers['x-workspace']).toBe(first.workspace(b.id))
    expect(piA).not.toBe(piB)
    expect(aliveAfterClose).toBe(false)
    expect(read.status).toBe(200)
    expect(read.headers['x-workspace']).toBe(first.workspace(a.id))
    expect(JSON.stringify(toolOutputs(read.chunks))).toContain('from session a')
    expect(textOfChunks(read.chunks)).toContain('Tool said: from session a')
    expect(reopened.resumed).toBe(true)
    expect(reopened.state.sessionId).toBe(piA)
    expect(transcript.filter((m) => m.role === 'user')).toHaveLength(2)
    expect(wroteC.headers['x-workspace']).toBe(first.workspace(c.id))
    expect(piC).not.toBe(piA)
    expect(workspaces).toEqual([a.id, b.id, c.id].sort())
    expect(mainEntries).toEqual([])
    expect(readFileSync(join(first.workspace(b.id), 'notes.txt'), 'utf8')).toBe('from session b')
  }, 90_000)
})

describe('scripts/smoke-local.ts', () => {
  test("with no model in the server's agent directory it says why it skips and exits 0, whatever keys the environment holds", () => {
    const { base } = tempBase()
    const env = { ...process.env, BANGENT_DB: join(base, 'data', 'bangent.sqlite'), BANGENT_WORKSPACE_ROOT: join(base, 'workspaces'), ANTHROPIC_API_KEY: 'test-not-a-key-0123' }
    const run = Bun.spawnSync([process.execPath, join(import.meta.dir, '../../../../scripts/smoke-local.ts')], { env, stdout: 'pipe', stderr: 'pipe' })
    const stdout = run.stdout.toString()
    evidence('smoke-no-model', { exitCode: run.exitCode, stdout, stderr: run.stderr.toString() })
    expect(run.exitCode).toBe(0)
    expect(stdout).toBe(`smoke-local: skipped: ${noModel(base)}; no network request was sent\n`)
  })
})

describe('workspace owner', () => {
  test("a Pi chat's workspace row records the signed-in owner", async () => {
    const { base } = tempBase()
    const server = await startPi(base)
    const session = server.sessions.create()
    const reply = await readChunks(await server.chat(session.id, 'Say hello.'))
    const db = new Database(join(base, 'data', 'rt', 'workspace.sqlite'), { readonly: true })
    const rows = db.query<{ workspace: string; root: string; user_id: string | null }, []>('SELECT workspace, root, user_id FROM workspaces').all()
    db.close()
    evidence('workspace-owner', { workspace: reply.headers['x-workspace'], rows })
    expect(textOfChunks(reply.chunks)).toBe('ack: Say hello.')
    expect(rows).toEqual([{ workspace: session.id, root: realpathSync(dirname(server.workspace(session.id))), user_id: server.ownerId }])
  }, 60_000)
})
