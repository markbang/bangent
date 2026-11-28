import { afterAll, afterEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { UIMessageChunk } from 'ai'
import { anthropicProvider, defaultPiModel, noCredential, requestedProvider, workspaceRoot } from '../../server/local/provider'
import { piArgv, piEnv, PiSessionStore, resolvePiCli } from '../../server/pi'
import { cleanup, tempBase } from '../runtime/helpers'
import { evidence, groupAlive, startFakeProvider, waitUntil, within } from '../pi/helpers'
import { boot, type Booted, chunkTypes, readChunks, textOfChunks } from './helpers'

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

const startPi = (base: string) => start(base, { env: { BANGENT_PROVIDER: 'pi' }, pi: fake.provider })

type DataApproval = { type: 'data-approval'; data: { runId: string; requestId: string; approvalId: string; command: string } }
const isApproval = (chunk: UIMessageChunk): chunk is UIMessageChunk & DataApproval => chunk.type === 'data-approval'
const toolOutputs = (chunks: UIMessageChunk[]) => chunks.flatMap((c) => (c.type === 'tool-output-available' || c.type === 'tool-output-error' ? [c] : []))

async function hostPid(server: Booted, chatId: string): Promise<number> {
  const session = await server.local.pi!.session(chatId)
  return server.local.runtime!.executor.get(session!.host.run.info().executorRunId!)!.pid
}

describe('provider selection', () => {
  test('BANGENT_PROVIDER is fake by default, pi when asked or with BANGENT_PI=1, and anything else fails clearly', () => {
    expect(requestedProvider({})).toBe('fake')
    expect(requestedProvider({ BANGENT_PROVIDER: 'fake' })).toBe('fake')
    expect(requestedProvider({ BANGENT_PROVIDER: 'pi' })).toBe('pi')
    expect(requestedProvider({ BANGENT_PI: '1' })).toBe('pi')
    expect(requestedProvider({ BANGENT_PI: '0' })).toBe('fake')
    expect(() => requestedProvider({ BANGENT_PROVIDER: 'anthropic' })).toThrow('BANGENT_PROVIDER must be "fake" or "pi", got "anthropic".')
    expect(() => requestedProvider({ BANGENT_PI: 'yes' })).toThrow('BANGENT_PI must be "1" or "0", got "yes".')
    expect(() => requestedProvider({ BANGENT_PROVIDER: 'fake', BANGENT_PI: '1' })).toThrow('contradicts')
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

  test('the real provider is Anthropic with only its key, the default or chosen model, and Pi not offline', () => {
    expect(anthropicProvider({})).toEqual({ error: noCredential, missing: true })
    const chosen = anthropicProvider({ ANTHROPIC_API_KEY: 'test-not-a-key' })
    expect(chosen).toEqual({ provider: { extensions: [], provider: 'anthropic', model: defaultPiModel, env: { ANTHROPIC_API_KEY: 'test-not-a-key' }, offline: false }, credential: 'ANTHROPIC_API_KEY' })
    expect(anthropicProvider({ ANTHROPIC_API_KEY: 'k', BANGENT_PI_MODEL: 'claude-opus-4-1' })).toMatchObject({ provider: { model: 'claude-opus-4-1' } })
    expect(anthropicProvider({ ANTHROPIC_API_KEY: 'k', BANGENT_PI_MODEL: 'bad model' })).toEqual({ error: expect.stringMatching(/^BANGENT_PI_MODEL must match/) })
    const provider = (chosen as { provider: Parameters<typeof piEnv>[1] }).provider
    const argv = piArgv(resolvePiCli(), '/state', provider)
    const env = piEnv('/state', provider)
    expect(argv).not.toContain('--offline')
    expect(argv.slice(argv.indexOf('--provider'))).toEqual(['--provider', 'anthropic', '--model', 'claude-sonnet-4-5'])
    expect(env.PI_OFFLINE).toBeUndefined()
    expect(env.ANTHROPIC_API_KEY).toBe('test-not-a-key')
    expect(piArgv(resolvePiCli(), '/state', fake.provider)).toContain('--offline')
    expect(piEnv('/state', fake.provider).PI_OFFLINE).toBe('1')
  })

  test('credentials: API key, then OAuth token, then bearer token, else an existing Pi login through BANGENT_PI_AGENT_DIR; Pi gets exactly the one picked', () => {
    const { base } = tempBase()
    const agentDir = join(base, 'agent')
    mkdirSync(agentDir)
    writeFileSync(join(agentDir, 'auth.json'), '{}')
    const all = { ANTHROPIC_API_KEY: 'test-key-aaaaaaaa', ANTHROPIC_OAUTH_TOKEN: 'test-oat-bbbbbbbb', ANTHROPIC_AUTH_TOKEN: 'test-bearer-cccccccc', BANGENT_PI_AGENT_DIR: agentDir }
    const picked = (env: Record<string, string>) => {
      const chosen = anthropicProvider(env)
      if ('error' in chosen) return chosen
      return { credential: chosen.credential, env: chosen.provider.env }
    }
    expect(picked(all)).toEqual({ credential: 'ANTHROPIC_API_KEY', env: { ANTHROPIC_API_KEY: 'test-key-aaaaaaaa' } })
    expect(picked({ ...all, ANTHROPIC_API_KEY: '' })).toEqual({ credential: 'ANTHROPIC_OAUTH_TOKEN', env: { ANTHROPIC_OAUTH_TOKEN: 'test-oat-bbbbbbbb' } })
    expect(picked({ ANTHROPIC_AUTH_TOKEN: 'test-bearer-cccccccc', BANGENT_PI_AGENT_DIR: agentDir })).toEqual({ credential: 'ANTHROPIC_AUTH_TOKEN', env: { ANTHROPIC_AUTH_TOKEN: 'test-bearer-cccccccc' } })
    expect(picked({ BANGENT_PI_AGENT_DIR: agentDir })).toEqual({ credential: 'BANGENT_PI_AGENT_DIR', env: { PI_CODING_AGENT_DIR: agentDir } })
    expect(picked({ BANGENT_PI_AGENT_DIR: 'agent' })).toEqual({ error: 'BANGENT_PI_AGENT_DIR must be an absolute path, got "agent"' })
    expect(picked({ BANGENT_PI_AGENT_DIR: join(base, 'none') })).toEqual({ error: expect.stringContaining(`BANGENT_PI_AGENT_DIR ${join(base, 'none')} is not a directory`) })
    mkdirSync(join(base, 'empty'))
    expect(picked({ ANTHROPIC_API_KEY: 'k', BANGENT_PI_AGENT_DIR: join(base, 'empty') })).toEqual({ error: `BANGENT_PI_AGENT_DIR ${join(base, 'empty')} has no auth.json; run \`pi auth login anthropic\` first` })

    const agent = anthropicProvider({ BANGENT_PI_AGENT_DIR: agentDir }) as { provider: Parameters<typeof piEnv>[1] }
    const env = piEnv(join(base, 'state'), agent.provider)
    expect(env.PI_CODING_AGENT_DIR).toBe(agentDir)
    expect(env.HOME).toBe(join(base, 'state', 'home'))
    for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_OAUTH_TOKEN', 'ANTHROPIC_AUTH_TOKEN']) expect(env[name] ?? null).toBeNull()
    expect(readFileSync(join(agentDir, 'auth.json'), 'utf8')).toBe('{}')
  })

  test('GET /api/config names the credential source of an active pi and never its value', async () => {
    const seen: Record<string, unknown> = {}
    for (const [name, value] of [['ANTHROPIC_OAUTH_TOKEN', 'test-oat-not-a-token'], ['ANTHROPIC_AUTH_TOKEN', 'test-bearer-not-a-token']] as const) {
      const { base } = tempBase()
      const server = await start(base, { env: { BANGENT_PROVIDER: 'pi', [name]: value } })
      const body = await (await server.app.fetch(new Request('http://localhost/api/config'))).json()
      seen[name] = { body, log: server.logs }
      expect(body).toMatchObject({ provider: 'pi', requestedProvider: 'pi', credential: name })
      expect(body).not.toHaveProperty('error')
      expect(server.logs).toEqual([expect.stringContaining(`bangent provider: pi (model claude-sonnet-4-5, credential from ${name})`)])
      expect(JSON.stringify(seen[name])).not.toContain(value)
    }
    evidence('config-credentials', seen)
  })

  test('GET /api/config: default fake answers as before; pi with a key is active and the key is never logged', async () => {
    const results: Record<string, unknown> = {}
    for (const [name, env] of [
      ['default', {}],
      ['pi-alias-with-key', { BANGENT_PI: '1', ANTHROPIC_API_KEY: 'test-not-a-key' }],
    ] as const) {
      const { base } = tempBase()
      const server = await start(base, { env })
      const config = await server.app.fetch(new Request('http://localhost/api/config'))
      const body = await config.json()
      // The real model is never called: no network in tests.
      const reply = server.local.config.provider === 'fake' ? textOfChunks((await readChunks(await server.chat(server.sessions.create().id, 'hello config'))).chunks) : '(not run)'
      results[name] = { status: config.status, body, log: server.logs, reply }
      expect(server.logs).toHaveLength(1)
      expect(server.logs.join('')).not.toContain('test-not-a-key')
      expect(JSON.stringify(body)).not.toContain('test-not-a-key')
      expect(body).toMatchObject({ workspaceRoot: join(base, 'workspaces'), workspaceRootSource: 'env' })
      expect(body).not.toHaveProperty('error')
    }
    const { base } = tempBase()
    const defaults = await start(base, { env: { BANGENT_WORKSPACE_ROOT: '' } })
    results['default-root'] = defaults.local.config
    evidence('config', results)
    expect(results.default).toMatchObject({ status: 200, body: { provider: 'fake', requestedProvider: 'fake' }, reply: 'You said: hello config' })
    expect(results['pi-alias-with-key']).toMatchObject({ body: { provider: 'pi', requestedProvider: 'pi' } })
    expect((results['pi-alias-with-key'] as { log: string[] }).log[0]).toStartWith('bangent provider: pi (model claude-sonnet-4-5, credential from ANTHROPIC_API_KEY) (requested=pi, effective=pi);')
    expect(defaults.local.config).toEqual({ provider: 'fake', requestedProvider: 'fake', configured: true, workspaceRoot: join(base, 'home', '.local', 'share', 'bangent', 'workspaces'), workspaceRootSource: 'default' })
    await expect(boot(tempBase().base, { env: { BANGENT_PROVIDER: 'e2b' } })).rejects.toThrow('BANGENT_PROVIDER must be "fake" or "pi", got "e2b".')
  })

  test('the startup line names requested and effective provider: explicit pi without a credential stays pi, the default is fake', async () => {
    const lines: Record<string, unknown> = {}
    for (const [name, env] of [
      ['BANGENT_PROVIDER=pi', { BANGENT_PROVIDER: 'pi' }],
      ['BANGENT_PI=1', { BANGENT_PI: '1' }],
    ] as const) {
      const { base } = tempBase()
      const server = await start(base, { env })
      const config = server.local.config
      const chat = await readChunks(await server.chat(server.sessions.create().id, 'hello'))
      lines[name] = { log: server.logs, config, chat: chat.chunks }
      expect(config).toMatchObject({ requestedProvider: 'pi', provider: 'pi' })
      expect(config.error).toBe(noCredential)
      expect(server.logs).toHaveLength(1)
      expect(server.logs[0]).toContain(`bangent provider: pi is unavailable: ${noCredential}; chat requests answer with this error (requested=pi, effective=pi);`)
      expect(server.logs[0]).not.toContain('effective=fake')
      expect('waitForIdle' in server.local.provider).toBe(false)
      expect(chat.chunks).toEqual([{ type: 'error', errorText: `Pi is unavailable: ${noCredential}` }])
    }
    const { base } = tempBase()
    const fakeServer = await start(base)
    const reply = await readChunks(await fakeServer.chat(fakeServer.sessions.create().id, 'hello default'))
    lines.default = { log: fakeServer.logs, config: fakeServer.local.config }
    evidence('requested-effective', lines)
    expect(fakeServer.local.config).toMatchObject({ requestedProvider: 'fake', provider: 'fake' })
    expect(fakeServer.logs).toEqual([expect.stringMatching(/^bangent provider: fake \(requested=fake, effective=fake\);/)])
    expect(textOfChunks(reply.chunks)).toBe('You said: hello default')
  })

  test('explicit pi without a usable credential never becomes fake: /api/config names the error, and a chat streams it with no assistant text', async () => {
    const results: Record<string, unknown> = {}
    for (const [name, env, reason] of [
      ['no-credential', { BANGENT_PROVIDER: 'pi' }, noCredential],
      ['bad-agent-dir', { BANGENT_PROVIDER: 'pi', BANGENT_PI_AGENT_DIR: '/nonexistent/bangent-agent' }, 'BANGENT_PI_AGENT_DIR /nonexistent/bangent-agent is not a directory'],
      ['bad-model', { BANGENT_PI: '1', ANTHROPIC_API_KEY: 'test-not-a-key', BANGENT_PI_MODEL: 'no such model' }, 'BANGENT_PI_MODEL must match'],
    ] as const) {
      const { base } = tempBase()
      const server = await start(base, { env })
      const config = await server.app.fetch(new Request('http://localhost/api/config'))
      const body = (await config.json()) as Record<string, unknown>
      const error = body.error
      const chat = await readChunks(await server.chat(server.sessions.create().id, 'hello'))
      results[name] = structuredClone({ config: [config.status, body], log: server.logs, chat: { status: chat.status, chunks: chat.chunks } })
      expect(body).toMatchObject({ provider: 'pi', requestedProvider: 'pi', error: expect.stringContaining(reason) })
      expect(body).not.toHaveProperty('fallback')
      expect(server.logs).toEqual([expect.stringContaining(`bangent provider: pi is unavailable: ${reason}`)])
      expect(server.logs.join('')).not.toContain('test-not-a-key')
      expect(chat.chunks.filter((c) => c.type === 'error')).toEqual([{ type: 'error', errorText: `Pi is unavailable: ${error}` }])
      expect(textOfChunks(chat.chunks)).toBe('')
      expect(chat.chunks.some((c) => c.type === 'text-start')).toBe(false)
    }
    evidence('pi-unavailable', results)
  })

  test("a Pi run that fails reaches the chat with Pi's own message, /api/config gains it, and a run that answers clears it", async () => {
    const { base } = tempBase()
    const noKey = { extensions: [], provider: 'anthropic', model: 'claude-sonnet-4-5' }
    const refusing = await start(base, { env: { BANGENT_PROVIDER: 'pi' }, pi: noKey })
    const session = refusing.sessions.create()
    const refusedConfigBefore = refusing.local.config.error
    const refused = await readChunks(await refusing.chat(session.id, 'Hi'))
    const refusedConfig = await (await refusing.app.fetch(new Request('http://localhost/api/config'))).json()
    await refusing.close()

    const { base: other } = tempBase()
    const server = await startPi(other)
    const failing = server.sessions.create()
    const modelError = await readChunks(await server.chat(failing.id, 'Fail. [[http:404]]'))
    const afterError = await (await server.app.fetch(new Request('http://localhost/api/config'))).json()
    const answered = await readChunks(await server.chat(failing.id, 'Say hello.'))
    const afterAnswer = await (await server.app.fetch(new Request('http://localhost/api/config'))).json()

    evidence('pi-run-failure', {
      refused: { errors: refused.chunks.filter((c) => c.type === 'error'), config: refusedConfig },
      modelError: { errors: modelError.chunks.filter((c) => c.type === 'error'), config: afterError },
      afterAnswer,
    })
    expect(refusedConfigBefore).toBeUndefined()
    const refusedError = refused.chunks.find((c) => c.type === 'error') as { errorText: string }
    expect(refusedError.errorText).toStartWith('Pi failed: Pi refused prompt: No API key found for anthropic.')
    expect(textOfChunks(refused.chunks)).toBe('')
    expect(refusedConfig).toMatchObject({ provider: 'pi', error: refusedError.errorText })
    const modelErrorText = (modelError.chunks.find((c) => c.type === 'error') as { errorText: string }).errorText
    expect(modelErrorText).toContain('404')
    expect(afterError).toMatchObject({ provider: 'pi', error: modelErrorText })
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
    const workspace = join(base, 'workspaces', server.ownerId, session.id)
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
      file: readFileSync(join(base, 'workspaces', server.ownerId, session.id, 'approved.txt'), 'utf8'),
    })
    expect(approval.data).toMatchObject({ runId, command: "sh -c 'printf approved > approved.txt'" })
    expect(answers).toEqual([
      { status: 200, body: { ok: true } },
      { status: 404, body: { error: expect.objectContaining({ code: 'approval-not-found' }) } },
    ])
    expect(toolOutputs(streamed.chunks)).toMatchObject([{ type: 'tool-output-available' }])
    expect(server.audit.map((e) => e.event)).toEqual(['pending', 'approved'])
    expect(history.filter((h) => h.kind === 'checkpoint').length).toBeGreaterThanOrEqual(3)
    expect(readFileSync(join(base, 'workspaces', server.ownerId, session.id, 'approved.txt'), 'utf8')).toBe('approved')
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
    results.workspace = readdirSync(join(base, 'workspaces', server.ownerId, session.id))
    evidence('http-abort', results)
    expect(existsSync(join(base, 'workspaces', server.ownerId, session.id, 'never.txt'))).toBe(false)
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
    const workspaces = readdirSync(join(base, 'workspaces', second.ownerId)).sort()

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
      files: { a: readFileSync(join(base, 'workspaces', first.ownerId, a.id, 'notes.txt'), 'utf8'), b: readFileSync(join(base, 'workspaces', first.ownerId, b.id, 'notes.txt'), 'utf8') },
    })
    expect(wroteA.headers['x-workspace']).toBe(join(base, 'workspaces', first.ownerId, a.id))
    expect(wroteB.headers['x-workspace']).toBe(join(base, 'workspaces', first.ownerId, b.id))
    expect(piA).not.toBe(piB)
    expect(aliveAfterClose).toBe(false)
    expect(read.status).toBe(200)
    expect(read.headers['x-workspace']).toBe(join(base, 'workspaces', first.ownerId, a.id))
    expect(JSON.stringify(toolOutputs(read.chunks))).toContain('from session a')
    expect(textOfChunks(read.chunks)).toContain('Tool said: from session a')
    expect(reopened.resumed).toBe(true)
    expect(reopened.state.sessionId).toBe(piA)
    expect(transcript.filter((m) => m.role === 'user')).toHaveLength(2)
    expect(wroteC.headers['x-workspace']).toBe(join(base, 'workspaces', first.ownerId, c.id))
    expect(piC).not.toBe(piA)
    expect(workspaces).toEqual([a.id, b.id, c.id].sort())
    expect(readFileSync(join(base, 'workspaces', first.ownerId, b.id, 'notes.txt'), 'utf8')).toBe('from session b')
  }, 90_000)
})

describe('scripts/smoke-local.ts', () => {
  test('without any credential source it says why it skips and exits 0', () => {
    const unset = new Set(['ANTHROPIC_API_KEY', 'ANTHROPIC_OAUTH_TOKEN', 'ANTHROPIC_AUTH_TOKEN', 'BANGENT_PI_AGENT_DIR'])
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !unset.has(key)))
    const run = Bun.spawnSync([process.execPath, join(import.meta.dir, '../../../../scripts/smoke-local.ts')], { env, stdout: 'pipe', stderr: 'pipe' })
    const stdout = run.stdout.toString()
    evidence('smoke-no-key', { exitCode: run.exitCode, stdout, stderr: run.stderr.toString() })
    expect(run.exitCode).toBe(0)
    expect(stdout).toBe(`smoke-local: skipped: ${noCredential}; no network request was sent\n`)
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
    expect(rows).toEqual([{ workspace: session.id, root: realpathSync(server.workspace(session.id)), user_id: server.ownerId }])
  }, 60_000)
})
