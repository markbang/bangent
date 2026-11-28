import { afterEach, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ApprovalHook, BridgeAuditEntry, LocalRuntime, RuntimeOptions, RuntimeStart, ToolBridge } from '../../server/runtime'
import { write } from '../workspace/helpers'
import { cleanup, open, rejection, startChild, tempBase } from './helpers'

afterEach(cleanup)

type Reply = { status: number; body: { ok: boolean; result?: any; error?: { code: string; message: string; approvalId?: string } } }

/** The stub tool client: one HTTP request over the run's Unix socket. */
async function call(bridge: Pick<ToolBridge, 'socketPath' | 'token'>, body: unknown, init: { token?: string | null; method?: string; path?: string } = {}): Promise<Reply> {
  const token = init.token === undefined ? bridge.token : init.token
  const response = await fetch(`http://bridge${init.path ?? '/tools'}`, {
    unix: bridge.socketPath,
    method: init.method ?? 'POST',
    headers: token === null ? {} : { authorization: `Bearer ${token}` },
    ...(init.method === 'GET' ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  })
  return { status: response.status, body: await response.json() }
}

const bash = (argv: unknown, extra: Record<string, unknown> = {}) => ({ tool: 'bash', args: { argv, ...extra } })
const rejected = (reply: Reply) => ({ status: reply.status, code: reply.body.error?.code, message: reply.body.error?.message })
const allowAll: ApprovalHook = () => ({ decision: 'allow' })
const tail = (audit: readonly BridgeAuditEntry[], n = 3) => audit.slice(-n).map(({ event, detail, approvalId }) => ({ event, detail, ...(approvalId && { approvalId }) }))
const evidence = (group: string, data: unknown) => console.log(`bridge-${group}:`, JSON.stringify(data))

const agentSpec: RuntimeStart['spec'] = { argv: ['sh', '-c', 'exec cat'], cwd: '', stdin: 'pipe', limits: { timeoutMs: 0 } }

async function setup(options: Omit<RuntimeOptions, 'dataDir'> = {}) {
  const dirs = tempBase()
  write(dirs.project, { 'README.md': 'readme' })
  const audit: BridgeAuditEntry[] = []
  const runtime = await open(dirs.data, { ...options, bridge: { onAudit: (e) => audit.push(e), ...options.bridge } })
  return { ...dirs, runtime, audit }
}

async function startAgent(runtime: LocalRuntime, project: string, spec = agentSpec) {
  const agent = await runtime.start({ workspace: 'ws', projectRoot: project, holder: 'pi', mode: 'agent-host', spec })
  return { agent, bridge: agent.bridge! }
}

async function endAgent(agent: { stdin: { end(): void } | null; exit: Promise<unknown> }) {
  agent.stdin!.end()
  await agent.exit
}

const checkpoints = async (runtime: LocalRuntime) => (await runtime.workspace.history('ws')).length
const groupAlive = (pgid: number) => Bun.spawnSync(['pgrep', '-g', String(pgid)]).exitCode === 0

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name))
}

describe('tool bridge', () => {
  test('bash: the agent reaches its endpoint through its environment; printf runs nested with checkpoints; the token is stored nowhere', async () => {
    const { project, data, runtime } = await setup()
    const lines: string[] = []
    const script = `const r = await fetch('http://bridge/tools', { unix: process.env.BANGENT_TOOL_SOCKET, method: 'POST', headers: { authorization: 'Bearer ' + process.env.BANGENT_TOOL_TOKEN }, body: JSON.stringify({ tool: 'bash', args: { argv: ['printf', 'from-agent'] } }) }); console.log(JSON.stringify({ status: r.status, body: await r.json() }))`
    const { agent: selfCalling } = await startAgent(runtime, project, { argv: [process.execPath, '-e', script], cwd: '', limits: { timeoutMs: 20000 }, onLine: (_s, l) => lines.push(l) })
    expect(await selfCalling.exit).toEqual({ kind: 'exited', code: 0 })
    const fromAgent = JSON.parse(lines[0]!)
    expect(fromAgent).toMatchObject({ status: 200, body: { ok: true, result: { stdout: 'from-agent', exit: { kind: 'exited', code: 0 } } } })

    const { agent, bridge } = await startAgent(runtime, project)
    const reply = await call(bridge, bash(['printf', 'hello']))
    expect(reply.status).toBe(200)
    expect(reply.body.ok).toBe(true)
    const result = reply.body.result
    expect(result).toMatchObject({ exit: { kind: 'exited', code: 0 }, signal: null, stdout: 'hello', stderr: '', truncated: { stdout: false, stderr: false }, bytes: { stdout: 5, stderr: 0 } })
    const nested = runtime.get(result.runId)!
    expect(nested).toMatchObject({ mode: 'command', parentRunId: agent.id, status: 'ended', postTrusted: true })
    expect(nested.preCheckpoint).not.toBeNull()

    const badCwd = await call(bridge, bash(['printf', 'x'], { cwd: 'missing-dir' }))
    expect(rejected(badCwd)).toMatchObject({ status: 422, code: 'cwd_missing' })
    expect(badCwd.body.error!.message).toContain('missing-dir')
    expect(badCwd.body.error!.message).not.toStartWith('cwd_missing:')

    await endAgent(agent)
    const tokens = [bridge.token, selfCalling.bridge!.token]
    const leaked = filesUnder(data).filter((f) => tokens.some((t) => readFileSync(f).includes(t)))
    expect(leaked).toEqual([])
    expect(JSON.stringify(runtime.get(agent.id))).not.toContain(bridge.token)
    evidence('bash', { fromAgent: { status: fromAgent.status, stdout: fromAgent.body.result.stdout }, result, nested: { parent: nested.parentRunId === agent.id, pre: nested.preCheckpoint, post: nested.postCheckpoint }, startFailure: rejected(badCwd), tokenFilesFound: leaked.length })
  })

  test('denied bash: shell and writing commands get approval_required and nothing runs; read-only git passes', async () => {
    const { project, runtime, audit } = await setup()
    const { agent, bridge } = await startAgent(runtime, project)
    const before = await checkpoints(runtime)
    const denied = [
      ['sh', '-c', 'printf x > denied.txt'],
      ['bash', '-c', 'printf x > denied.txt'],
      ['rm', '-rf', 'README.md'],
      ['mv', 'README.md', 'denied.txt'],
      ['cp', 'README.md', 'denied.txt'],
      ['touch', 'denied.txt'],
      ['sed', '-i', 's/readme/x/', 'README.md'],
      ['find', '.', '-exec', 'touch', 'denied.txt', ';'],
      ['/bin/cat', 'README.md'],
      ['git', 'push', '--force'],
      ['git', 'diff', '--output=denied.txt'],
      ['rg', '--pre', 'touch', 'x'],
    ]
    const replies = await Promise.all(denied.map((argv) => call(bridge, bash(argv))))
    for (const reply of replies) {
      expect(reply.status).toBe(403)
      expect(reply.body.error!.code).toBe('approval_required')
      expect(reply.body.error!.message).toStartWith('command requires approval')
    }
    expect(existsSync(join(project, 'denied.txt'))).toBe(false)
    expect(readFileSync(join(project, 'README.md'), 'utf8')).toBe('readme')
    const checkpointsAdded = (await checkpoints(runtime)) - before
    expect(checkpointsAdded).toBe(0)
    expect(audit.filter((e) => e.event === 'denied').map((e) => e.detail)).toEqual(expect.arrayContaining(['sh', 'rm', '/bin/cat']))

    const git = await call(bridge, bash(['git', 'status']))
    expect(git.status).toBe(200)
    await endAgent(agent)
    evidence('denied', { first: rejected(replies[0]!), all: replies.map((r, i) => ({ argv0: denied[i]![0], ...rejected(r) })), checkpointsAdded, gitStatus: git.body.result.exit, auditTail: tail(audit) })
  })

  test('pending approval: 202 approval_pending with its id, the hook saw argv/cwd/run id, nothing started', async () => {
    const seen: unknown[] = []
    const { project, runtime, audit } = await setup({
      bridge: {
        approval: (request) => {
          seen.push(request)
          return { decision: 'pending', approvalId: 'approval-1' }
        },
      },
    })
    const { agent, bridge } = await startAgent(runtime, project)
    const before = await checkpoints(runtime)
    const reply = await call(bridge, bash(['touch', 'pending.txt'], { cwd: '' }))
    expect(reply.status).toBe(202)
    expect(reply.body).toMatchObject({ ok: false, error: { code: 'approval_pending', approvalId: 'approval-1' } })
    expect(reply.body.error!.message).toContain('nothing ran')
    expect(seen).toEqual([{ runId: agent.id, tool: 'bash', argv: ['touch', 'pending.txt'], cwd: '' }])
    expect(existsSync(join(project, 'pending.txt'))).toBe(false)
    expect(await checkpoints(runtime)).toBe(before)
    expect(tail(audit, 1)).toEqual([{ event: 'pending', detail: 'touch', approvalId: 'approval-1' }])
    await endAgent(agent)
    evidence('pending', { ...rejected(reply), approvalId: reply.body.error!.approvalId, hookCalls: seen.length, auditTail: tail(audit, 2) })
  })

  test('an absolute path works inside the workspace; outside it only read, only under a read root, and never through a link', async () => {
    const outer = tempBase().base
    const skills = join(outer, 'skills')
    mkdirSync(join(skills, 'review'), { recursive: true })
    writeFileSync(join(skills, 'review', 'SKILL.md'), 'Review carefully.')
    writeFileSync(join(outer, 'models.json'), '{"providers":{}}')
    symlinkSync(join(outer, 'models.json'), join(skills, 'leak.json'))
    const { project, runtime } = await setup({ bridge: { readRoots: [realpathSync(skills)] } })
    const { agent, bridge } = await startAgent(runtime, project)
    const root = realpathSync(project)
    const results = {
      readInside: await call(bridge, { tool: 'read', args: { path: join(root, 'README.md') } }),
      writeInside: await call(bridge, { tool: 'write', args: { path: join(root, 'notes', 'a.txt'), content: 'a' } }),
      readSkill: await call(bridge, { tool: 'read', args: { path: join(realpathSync(skills), 'review', 'SKILL.md') } }),
      writeSkill: await call(bridge, { tool: 'write', args: { path: join(realpathSync(skills), 'review', 'SKILL.md'), content: 'pwned' } }),
      readBeside: await call(bridge, { tool: 'read', args: { path: join(realpathSync(outer), 'models.json') } }),
      readUp: await call(bridge, { tool: 'read', args: { path: join(realpathSync(skills), '..', 'models.json') } }),
      readLink: await call(bridge, { tool: 'read', args: { path: join(realpathSync(skills), 'leak.json') } }),
    }
    await endAgent(agent)
    evidence('absolute-paths', Object.fromEntries(Object.entries(results).map(([name, reply]) => [name, reply.body.ok ? reply.body.result : rejected(reply)])))
    expect(results.readInside.body).toEqual({ ok: true, result: { path: 'README.md', content: 'readme', bytes: 6 } })
    expect(results.writeInside.body).toMatchObject({ ok: true, result: { path: 'notes/a.txt' } })
    expect(readFileSync(join(project, 'notes', 'a.txt'), 'utf8')).toBe('a')
    expect(results.readSkill.body).toEqual({ ok: true, result: { path: join(realpathSync(skills), 'review', 'SKILL.md'), content: 'Review carefully.', bytes: 17 } })
    for (const name of ['writeSkill', 'readBeside', 'readUp'] as const) expect(rejected(results[name])).toMatchObject({ status: 400, code: 'path_absolute' })
    expect(rejected(results.readLink).code).toBe('path_symlink_file')
    expect(readFileSync(join(skills, 'review', 'SKILL.md'), 'utf8')).toBe('Review carefully.')
  })

  test('path escapes: absolute, .., symlink file and symlink directory each fail with their own code and touch nothing outside', async () => {
    const { project, base, runtime } = await setup()
    const outside = join(base, 'outside')
    mkdirSync(outside)
    writeFileSync(join(outside, 'secret.txt'), 'secret')
    symlinkSync(join(outside, 'secret.txt'), join(project, 'link.txt'))
    symlinkSync(outside, join(project, 'linkdir'))
    const { agent, bridge } = await startAgent(runtime, project)
    const cases = {
      absolute: { tool: 'read', args: { path: join(outside, 'secret.txt') } },
      dotdot: { tool: 'read', args: { path: '../outside/secret.txt' } },
      symlinkFile: { tool: 'read', args: { path: 'link.txt' } },
      symlinkDir: { tool: 'read', args: { path: 'linkdir/secret.txt' } },
      writeSymlinkFile: { tool: 'write', args: { path: 'link.txt', content: 'pwned' } },
      writeSymlinkDir: { tool: 'write', args: { path: 'linkdir/new.txt', content: 'pwned' } },
      editSymlinkFile: { tool: 'edit', args: { path: 'link.txt', oldText: 'secret', newText: 'pwned' } },
      linkToDir: { tool: 'read', args: { path: 'linkdir' } },
      empty: { tool: 'read', args: { path: '' } },
      nul: { tool: 'read', args: { path: 'a\0b' } },
      gitDir: { tool: 'write', args: { path: '.git/config', content: '[core]' } },
    }
    const out: Record<string, ReturnType<typeof rejected>> = {}
    for (const [name, body] of Object.entries(cases)) out[name] = rejected(await call(bridge, body))
    expect(out.absolute).toEqual({ status: 400, code: 'path_absolute', message: `path ${join(outside, 'secret.txt')} is outside the workspace root ${realpathSync(project)}; use a path inside it` })
    expect(out.dotdot).toEqual({ status: 400, code: 'path_escape', message: "path ../outside/secret.txt has a '..' segment; paths must stay inside the workspace root" })
    expect(out.symlinkFile).toEqual({ status: 400, code: 'path_symlink_file', message: 'link.txt is a symbolic link; links are not followed' })
    expect(out.symlinkDir).toEqual({ status: 400, code: 'path_symlink_dir', message: 'path linkdir/secret.txt goes through linkdir, a symbolic link to a directory; links are not followed' })
    expect(out.writeSymlinkFile!.code).toBe('path_symlink_file')
    expect(out.writeSymlinkDir).toEqual({ status: 400, code: 'path_symlink_dir', message: 'path linkdir/new.txt goes through linkdir, a symbolic link to a directory; links are not followed' })
    expect(out.editSymlinkFile!.code).toBe('path_symlink_file')
    expect(out.linkToDir).toEqual({ status: 400, code: 'path_symlink_dir', message: 'linkdir is a symbolic link to a directory; links are not followed' })
    expect(out.empty!.code).toBe('path_invalid')
    expect(out.nul!.code).toBe('path_invalid')
    expect(out.gitDir).toEqual({ status: 403, code: 'path_protected', message: 'path .git/config is inside .git, which tools do not write' })
    expect(new Set([out.absolute, out.dotdot, out.symlinkFile, out.symlinkDir].map((o) => o!.code)).size).toBe(4)

    expect(readFileSync(join(outside, 'secret.txt'), 'utf8')).toBe('secret')
    expect(readdirSync(outside)).toEqual(['secret.txt'])
    expect(lstatSync(join(project, 'link.txt')).isSymbolicLink()).toBe(true)
    expect(existsSync(join(project, '.git'))).toBe(false)
    await endAgent(agent)
    evidence('paths', out)
  })

  test('file tools: write, read and edit round trip atomically, keep the mode, leave no temporary file, and enforce the file limit', async () => {
    const { project, runtime } = await setup({ bridge: { fileLimitBytes: 16 } })
    const { agent, bridge } = await startAgent(runtime, project)
    const dir = join(project, 'notes')
    const ok = async (body: unknown) => {
      const reply = await call(bridge, body)
      expect(reply.status).toBe(200)
      return reply.body.result
    }
    const written = await ok({ tool: 'write', args: { path: 'notes/a.txt', content: 'hello' } })
    expect(written).toEqual({ path: 'notes/a.txt', bytes: 5 })
    expect(await ok({ tool: 'read', args: { path: './notes/a.txt' } })).toEqual({ path: 'notes/a.txt', content: 'hello', bytes: 5 })
    chmodSync(join(dir, 'a.txt'), 0o640)
    const edited = await ok({ tool: 'edit', args: { path: 'notes/a.txt', oldText: 'hello', newText: 'hi $&' } })
    expect(edited).toEqual({ path: 'notes/a.txt', bytes: 5 })
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('hi $&')
    expect(statSync(join(dir, 'a.txt')).mode & 0o777).toBe(0o640)
    expect(readdirSync(dir)).toEqual(['a.txt'])

    writeFileSync(join(dir, 'twice.txt'), 'ab ab')
    const noMatch = rejected(await call(bridge, { tool: 'edit', args: { path: 'notes/a.txt', oldText: 'absent', newText: 'x' } }))
    const ambiguous = rejected(await call(bridge, { tool: 'edit', args: { path: 'notes/twice.txt', oldText: 'ab', newText: 'x' } }))
    const missing = rejected(await call(bridge, { tool: 'read', args: { path: 'notes/none.txt' } }))
    expect(noMatch).toMatchObject({ status: 409, code: 'edit_no_match' })
    expect(ambiguous).toEqual({ status: 409, code: 'edit_ambiguous', message: 'oldText occurs 2 times in notes/twice.txt; include more context so it matches once' })
    expect(missing).toMatchObject({ status: 404, code: 'file_not_found' })

    chmodSync(dir, 0o500)
    const failed = rejected(await call(bridge, { tool: 'write', args: { path: 'notes/a.txt', content: 'lost' } }))
    chmodSync(dir, 0o700)
    expect(failed.code).toBe('io_failed')
    expect(readdirSync(dir).sort()).toEqual(['a.txt', 'twice.txt'])
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('hi $&')

    writeFileSync(join(project, 'big.txt'), 'x'.repeat(17))
    const tooBig = {
      write: rejected(await call(bridge, { tool: 'write', args: { path: 'notes/big.txt', content: 'y'.repeat(17) } })),
      read: rejected(await call(bridge, { tool: 'read', args: { path: 'big.txt' } })),
      edit: rejected(await call(bridge, { tool: 'edit', args: { path: 'notes/a.txt', oldText: 'hi', newText: 'h'.repeat(14) } })),
    }
    expect(tooBig.write).toEqual({ status: 413, code: 'file_too_large', message: 'notes/big.txt is 17 bytes, over the 16-byte file limit' })
    expect(tooBig.read).toEqual({ status: 413, code: 'file_too_large', message: 'big.txt is 17 bytes, over the 16-byte file limit' })
    expect(tooBig.edit).toEqual({ status: 413, code: 'file_too_large', message: 'notes/a.txt is 17 bytes, over the 16-byte file limit' })
    expect(existsSync(join(dir, 'big.txt'))).toBe(false)
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('hi $&')
    expect(readdirSync(dir).sort()).toEqual(['a.txt', 'twice.txt'])
    await endAgent(agent)
    evidence('files', { written, edited, noMatch, ambiguous, missing, writeFailure: failed, tooBig, leftovers: readdirSync(dir).filter((n) => n.endsWith('.tmp')) })
  })

  test('bash output past outputLimitBytes is a normal result with truncated and capped text', async () => {
    const { project, runtime } = await setup()
    const { agent, bridge } = await startAgent(runtime, project)
    const reply = await call(bridge, bash(['printf', 'x'.repeat(5000)], { outputLimitBytes: 100 }))
    expect(reply.status).toBe(200)
    const result = reply.body.result
    expect(result).toMatchObject({ exit: { kind: 'exited', code: 0 }, truncated: { stdout: true, stderr: false }, bytes: { stdout: 5000, stderr: 0 } })
    expect(result.stdout).toBe('x'.repeat(100))
    await endAgent(agent)
    evidence('output', { exit: result.exit, truncated: result.truncated, bytes: result.bytes, stdoutLength: result.stdout.length })
  })

  test('bash timeout is a normal result with exit timeout and its signal, and no process of the group remains', async () => {
    const { project, runtime } = await setup({ executor: { graceMs: 200 } })
    const { agent, bridge } = await startAgent(runtime, project)
    const started = Date.now()
    const reply = await call(bridge, bash(['tail', '-f', '/dev/null'], { timeoutMs: 300 }))
    const elapsed = Date.now() - started
    expect(reply.status).toBe(200)
    const result = reply.body.result
    expect(result).toMatchObject({ exit: { kind: 'timeout', signal: 'SIGTERM' }, signal: 'SIGTERM' })
    const pgid = runtime.executor.get(runtime.get(result.runId)!.executorRunId!)!.pid
    expect(groupAlive(pgid)).toBe(false)
    await endAgent(agent)
    evidence('timeout', { exit: result.exit, signal: result.signal, elapsedMs: elapsed, groupAlive: groupAlive(pgid) })
  })

  test('concurrent bash requests all complete, one nested command after another; a missing program is command_not_found', async () => {
    const { project, runtime } = await setup({ bridge: { approval: allowAll } })
    const { agent, bridge } = await startAgent(runtime, project)
    const started = Date.now()
    const replies = await Promise.all([1, 2, 3, 4].map((i) => call(bridge, bash(['sh', '-c', `sleep 0.2; printf ${i}`]))))
    const elapsed = Date.now() - started
    expect(replies.map((r) => [r.status, r.body.result.stdout])).toEqual([1, 2, 3, 4].map((i) => [200, String(i)]))
    const intervals = replies.map((r) => runtime.get(r.body.result.runId)!).sort((a, b) => a.startedAt - b.startedAt)
    for (let i = 1; i < intervals.length; i++) expect(intervals[i]!.startedAt).toBeGreaterThanOrEqual(intervals[i - 1]!.endedAt!)
    expect(elapsed).toBeGreaterThanOrEqual(800)

    const notFound = rejected(await call(bridge, bash(['no-such-program-xyz'])))
    expect(notFound).toMatchObject({ status: 422, code: 'command_not_found' })
    await endAgent(agent)
    evidence('concurrency', { requests: replies.length, statuses: replies.map((r) => r.status), elapsedMs: elapsed, serialized: true, startFailure: notFound })
  })

  test('a wrong or missing token is 401 unauthorized and audited without the token', async () => {
    const { project, runtime, audit } = await setup()
    const { agent, bridge } = await startAgent(runtime, project)
    const wrong = rejected(await call(bridge, bash(['printf', 'x']), { token: 'not-the-token' }))
    const missing = rejected(await call(bridge, bash(['printf', 'x']), { token: null }))
    expect(wrong).toEqual({ status: 401, code: 'unauthorized', message: `wrong token; send Authorization: Bearer <token> with the token of agent run ${agent.id}` })
    expect(missing).toMatchObject({ status: 401, code: 'unauthorized' })
    expect(tail(audit, 2)).toEqual([
      { event: 'unauthorized', detail: 'wrong token' },
      { event: 'unauthorized', detail: 'no bearer token' },
    ])
    expect(bridge.audit.length).toBe(2)
    expect(JSON.stringify(audit)).not.toContain(bridge.token)
    await endAgent(agent)
    evidence('auth', { wrong, missing, auditTail: tail(audit, 3) })
  })

  test('the endpoint ends with its run (exit, cancel, failed post, failed start); an old token against a newer run is 401 and audited', async () => {
    const { project, runtime, audit } = await setup()
    const first = await startAgent(runtime, project)
    const old = { socketPath: first.bridge.socketPath, token: first.bridge.token }
    expect((await call(old, bash(['true']))).status).toBe(200)
    await endAgent(first.agent)
    expect(existsSync(old.socketPath)).toBe(false)
    const refused = await rejection(call(old, bash(['true'])))
    expect(refused.code).toBe('ENOENT')
    expect(tail(first.bridge.audit, 1)).toEqual([{ event: 'closed', detail: 'agent run ended: exited' }])

    const second = await startAgent(runtime, project)
    expect(second.bridge.socketPath).not.toBe(old.socketPath)
    const reused = rejected(await call(second.bridge, bash(['true']), { token: old.token }))
    expect(reused).toEqual({ status: 401, code: 'unauthorized', message: `token of ended agent run ${first.agent.id}; send Authorization: Bearer <token> with the token of agent run ${second.agent.id}` })
    expect(tail(second.bridge.audit, 1)).toEqual([{ event: 'unauthorized', detail: `token of ended agent run ${first.agent.id}` }])
    await second.agent.cancel()
    expect(existsSync(second.bridge.socketPath)).toBe(false)
    expect(tail(second.bridge.audit, 1)).toEqual([{ event: 'closed', detail: 'agent run ended: cancelled' }])

    write(project, { 'secret.txt': 's' })
    const failedPost = await startAgent(runtime, project, { argv: ['sh', '-c', 'chmod 000 secret.txt'], cwd: '', limits: { timeoutMs: 0 } })
    await failedPost.agent.exit
    chmodSync(join(project, 'secret.txt'), 0o600)
    expect(failedPost.agent.info().postCheckpoint).toBeNull()
    expect(existsSync(failedPost.bridge.socketPath)).toBe(false)

    const auditBefore = audit.length
    const startFailure = await rejection(runtime.start({ workspace: 'ws', projectRoot: project, holder: 'pi', mode: 'agent-host', spec: { argv: ['no-such-agent-xyz'], cwd: '', limits: { timeoutMs: 0 } } }))
    expect(startFailure.code).toBe('command_not_found')
    expect(audit.slice(auditBefore).map((e) => [e.event, e.detail])).toEqual([['closed', 'the agent host did not start']])
    expect(readdirSync(dirname(old.socketPath))).toEqual([])
    expect(runtime.lease('ws')).toBeUndefined()
    evidence('lifecycle', { closedRequest: { code: refused.code, socketExists: false }, oldTokenOnNewRun: reused, startFailure: startFailure.code, socketsLeft: 0, auditTail: tail(audit, 6) })
  })

  test('the socket is 0600 in a 0700 directory, even when the directory was left more open', async () => {
    const { project, data } = tempBase()
    mkdirSync(join(data, 'bridge'), { recursive: true, mode: 0o755 })
    chmodSync(join(data, 'bridge'), 0o755)
    const runtime = await open(data, { bridge: { onAudit: () => {} } })
    const { agent, bridge } = await startAgent(runtime, project)
    const socket = lstatSync(bridge.socketPath)
    expect(socket.isSocket()).toBe(true)
    expect(socket.mode & 0o777).toBe(0o600)
    expect(statSync(dirname(bridge.socketPath)).mode & 0o777).toBe(0o700)
    expect(dirname(bridge.socketPath)).toBe(join(data, 'bridge'))
    await endAgent(agent)
    evidence('mode', { socket: (socket.mode & 0o777).toString(8), dir: (statSync(dirname(bridge.socketPath)).mode & 0o777).toString(8) })
  })

  test('request validation: bad JSON, unknown tool, missing argv, a command string and other shapes are refused before anything runs', async () => {
    const { project, runtime } = await setup({ bridge: { approval: allowAll } })
    const { agent, bridge } = await startAgent(runtime, project)
    const before = await checkpoints(runtime)
    const out = {
      malformedJson: rejected(await call(bridge, '{"tool":')),
      unknownTool: rejected(await call(bridge, { tool: 'delete', args: {} })),
      missingArgv: rejected(await call(bridge, { tool: 'bash', args: {} })),
      commandString: rejected(await call(bridge, { tool: 'bash', args: { command: 'printf hi > cmd.txt' } })),
      argvString: rejected(await call(bridge, bash('printf hi'))),
      shellLine: rejected(await call(bridge, bash(['printf hi > cmd.txt']))),
      extraField: rejected(await call(bridge, bash(['printf', 'hi'], { shell: true }))),
      badLimit: rejected(await call(bridge, bash(['printf', 'hi'], { timeoutMs: -1 }))),
      noArgs: rejected(await call(bridge, { tool: 'read' })),
      get: rejected(await call(bridge, null, { method: 'GET' })),
      otherPath: rejected(await call(bridge, bash(['true']), { path: '/other' })),
    }
    expect(out.malformedJson).toMatchObject({ status: 400, code: 'invalid_json' })
    expect(out.unknownTool).toEqual({ status: 400, code: 'unknown_tool', message: 'unknown tool "delete"; the tools are bash, read, write and edit' })
    expect(out.missingArgv).toEqual({ status: 400, code: 'invalid_request', message: 'bash.args.argv must be a non-empty array of strings' })
    expect(out.commandString).toEqual({ status: 400, code: 'invalid_request', message: 'bash takes argv, an array of program and arguments; a shell command string is not accepted' })
    expect(out.argvString!.code).toBe('invalid_request')
    expect(out.shellLine!.code).toBe('invalid_request')
    expect(out.extraField!.code).toBe('invalid_request')
    expect(out.badLimit!.code).toBe('invalid_request')
    expect(out.noArgs!.code).toBe('invalid_request')
    expect(out.get).toMatchObject({ status: 405, code: 'method_not_allowed' })
    expect(out.otherPath).toMatchObject({ status: 404, code: 'not_found' })
    expect(existsSync(join(project, 'cmd.txt'))).toBe(false)
    expect(await checkpoints(runtime)).toBe(before)
    await endAgent(agent)
    evidence('validation', out)
  })
})

describe('tool bridge after a crash', () => {
  test('SIGKILL leaves a socket nobody answers; the next open removes it', async () => {
    const { project, data } = tempBase()
    write(project, { 'a.txt': 'original' })
    const { proc, report } = await startChild({ data, project, mode: 'agent' })
    const socketPath = report!.socketPath as string
    expect(lstatSync(socketPath).isSocket()).toBe(true)
    proc.kill('SIGKILL')
    await proc.exited
    const refused = await rejection(call({ socketPath, token: 'any' }, bash(['true'])))
    expect(refused.code).toBe('ECONNREFUSED')
    const runtime = await open(data, { bridge: { onAudit: () => {} } })
    expect(runtime.staleSockets).toEqual([socketPath])
    expect(existsSync(socketPath)).toBe(false)
    const { agent, bridge } = await startAgent(runtime, project)
    expect(bridge.socketPath).not.toBe(socketPath)
    await endAgent(agent)
    evidence('crash', { afterKill: refused.code, staleSocketsRemoved: runtime.staleSockets.length, socketExists: existsSync(socketPath) })
  })
})

describe('tool bridge resource limits', () => {
  const busyLoop = ['sh', '-c', 'while :; do :; done']
  const pgidOf = (runtime: LocalRuntime, runId: string) => runtime.executor.get(runtime.get(runId)!.executorRunId!)!.pid

  test('cpuSeconds kills a busy loop with SIGXCPU: limit_exceeded naming the limit and value, distinct from a timeout, no process left', async () => {
    const { project, runtime } = await setup({ bridge: { approval: allowAll }, executor: { graceMs: 200 } })
    const { agent, bridge } = await startAgent(runtime, project)
    const killed = await call(bridge, bash(busyLoop, { cpuSeconds: 1, timeoutMs: 20_000 }))
    expect(killed.status).toBe(422)
    const error = killed.body.error as Record<string, any>
    expect(error).toMatchObject({
      code: 'limit_exceeded',
      message: 'command was killed by SIGXCPU for exceeding cpuSeconds=1; raise bash.args.cpuSeconds or make the command do less work',
      limit: 'cpuSeconds',
      requested: 1,
      exit: { kind: 'limit', limit: 'cpuSeconds', signal: 'SIGXCPU' },
      signal: 'SIGXCPU',
      limits: { cpuSeconds: 1, timeoutMs: 20_000 },
    })
    const killedGroup = pgidOf(runtime, error.runId)
    expect(groupAlive(killedGroup)).toBe(false)

    const timedOut = await call(bridge, bash(busyLoop, { cpuSeconds: 30, timeoutMs: 300 }))
    expect(timedOut.status).toBe(200)
    expect(timedOut.body.result).toMatchObject({ exit: { kind: 'timeout', signal: 'SIGTERM' }, limits: { cpuSeconds: 30, timeoutMs: 300 } })
    const timedOutGroup = pgidOf(runtime, timedOut.body.result.runId)
    expect(groupAlive(timedOutGroup)).toBe(false)
    await endAgent(agent)
    evidence('cpu-limit', {
      killed: { status: killed.status, code: error.code, message: error.message, limit: error.limit, requested: error.requested, exit: error.exit, signal: error.signal, groupAlive: groupAlive(killedGroup) },
      timeout: { status: timedOut.status, exit: timedOut.body.result.exit, limits: timedOut.body.result.limits, groupAlive: groupAlive(timedOutGroup) },
    })
  })

  test('memoryBytes: a group at 2x the limit is limit_exceeded with the requested and applied limit; at 0.8x it completes; no process left', async () => {
    const { project, runtime } = await setup({ bridge: { approval: allowAll }, executor: { graceMs: 200 } })
    const { agent, bridge } = await startAgent(runtime, project)
    const limit = 64 * 1024 * 1024
    const hold = (mib: number, seconds: number) => ['python3', '-c', `import time\nb = b'\\x01' * (${mib} << 20)\ntime.sleep(${seconds})`]
    const over = await call(bridge, bash(hold(128, 30), { memoryBytes: limit, memorySampleMs: 50, timeoutMs: 20_000 }))
    expect(over.status).toBe(422)
    const error = over.body.error as Record<string, any>
    expect(error).toMatchObject({
      code: 'limit_exceeded',
      limit: 'memoryBytes',
      requested: limit,
      exit: { kind: 'limit', limit: 'memoryBytes', signal: 'SIGTERM' },
      signal: 'SIGTERM',
      limits: { memoryBytes: limit, memorySampleMs: 50, timeoutMs: 20_000 },
      memory: { limitBytes: limit, backstopBytes: limit + 1024 ** 3, sampleMs: 50 },
    })
    expect(error.memory.peakRssBytes).toBeGreaterThan(limit)
    expect(error.message).toStartWith('command was stopped (SIGTERM) when its process group reached ')
    const overGroup = pgidOf(runtime, error.runId)
    expect(groupAlive(overGroup)).toBe(false)

    const under = await call(bridge, bash(hold(44, 1), { memoryBytes: limit, memorySampleMs: 50 }))
    expect(under.status).toBe(200)
    expect(under.body.result).toMatchObject({ exit: { kind: 'exited', code: 0 }, limits: { memoryBytes: limit } })
    expect(under.body.result.memory.peakRssBytes).toBeLessThan(limit)
    expect(under.body.result.memory.samples).toBeGreaterThan(5)
    await endAgent(agent)
    evidence('memory-limit', {
      over: { status: over.status, code: error.code, message: error.message, limit: error.limit, requested: error.requested, exit: error.exit, signal: error.signal, memory: error.memory, groupAlive: groupAlive(overGroup) },
      under: { status: under.status, exit: under.body.result.exit, memory: under.body.result.memory, ratio: +(under.body.result.memory.peakRssBytes / limit).toFixed(2) },
    })
  })

  test('a memory sampler failure mid-run is limit_unavailable with the reason, distinct from limit_exceeded and approval_required', async () => {
    const { base } = tempBase()
    const procRoot = join(base, 'proc-unreadable')
    mkdirSync(procRoot)
    chmodSync(procRoot, 0o000)
    try {
      const { project, runtime } = await setup({ bridge: { approval: allowAll }, executor: { graceMs: 200, procRoot } })
      const { agent, bridge } = await startAgent(runtime, project)
      const reply = await call(bridge, bash(['sleep', '30'], { memoryBytes: 64 * 1024 * 1024, memorySampleMs: 50 }))
      expect(reply.status).toBe(422)
      const error = reply.body.error as Record<string, any>
      expect(error).toMatchObject({
        code: 'limit_unavailable',
        limit: 'memoryBytes',
        requested: 64 * 1024 * 1024,
        unavailable: [{ limit: 'memoryBytes', requested: 64 * 1024 * 1024 }],
        exit: { kind: 'limit-unavailable', limit: 'memoryBytes', signal: 'SIGTERM' },
        signal: 'SIGTERM',
      })
      expect(error.reason).toContain('the memory sampler failed: cannot list')
      expect(error.message).toBe(`${error.reason}; the command was stopped`)
      const group = pgidOf(runtime, error.runId)
      expect(groupAlive(group)).toBe(false)
      expect(runtime.get(error.runId)).toMatchObject({ postTrusted: false })
      await endAgent(agent)
      evidence('memory-sampler-failure', { status: reply.status, code: error.code, message: error.message, limit: error.limit, requested: error.requested, exit: error.exit, signal: error.signal, groupAlive: groupAlive(group) })
    } finally {
      chmodSync(procRoot, 0o700)
    }
  })

  test('invalid cpuSeconds or memoryBytes is invalid_request before approval and before anything starts', async () => {
    let hookCalls = 0
    const { project, runtime } = await setup({ bridge: { approval: () => (hookCalls++, { decision: 'allow' }) } })
    const { agent, bridge } = await startAgent(runtime, project)
    const before = await checkpoints(runtime)
    const values = { cpuSeconds: [0, -1, 1.5, '1', null], memoryBytes: [0, -5, 2.5, '64'], memorySampleMs: [0, 2.5] }
    const out: { field: string; value: unknown; status: number; code?: string; message?: string }[] = []
    for (const [field, list] of Object.entries(values)) {
      for (const value of list) out.push({ field, value, ...rejected(await call(bridge, bash(['touch', 'limit.txt'], { [field]: value }))) })
    }
    for (const reply of out) expect(reply).toMatchObject({ status: 400, code: 'invalid_request', message: `bash.args.${reply.field} must be a positive integer` })
    const sampleAlone = rejected(await call(bridge, bash(['true'], { memorySampleMs: 100 })))
    expect(sampleAlone).toEqual({ status: 400, code: 'invalid_request', message: 'bash.args.memorySampleMs needs bash.args.memoryBytes' })
    out.push({ field: 'memorySampleMs without memoryBytes', value: 100, ...sampleAlone })
    expect(hookCalls).toBe(0)
    expect(existsSync(join(project, 'limit.txt'))).toBe(false)
    expect(await checkpoints(runtime)).toBe(before)
    await endAgent(agent)
    evidence('limit-validation', { replies: out, hookCalls })
  })

  test('a limit above the server hard limit is limit_unavailable naming the limit and value, and nothing runs', async () => {
    const { project, data } = tempBase()
    const token = `bangent-limit-${crypto.randomUUID()}`
    const marker = (name: string) => `${token}-${name}`
    const requests = [
      bash(['touch', marker('cpu')], { cpuSeconds: 2000 }),
      bash(['touch', marker('memory')], { memoryBytes: 512 * 1024 ** 3 }),
      bash(['touch', marker('both')], { cpuSeconds: 1000, memoryBytes: 512 * 1024 ** 3 }),
      bash(['printf', 'within'], { cpuSeconds: 5, memoryBytes: 1024 ** 3 }),
    ]
    const proc = Bun.spawn([process.execPath, join(import.meta.dir, 'child.ts'), JSON.stringify({ data, project, mode: 'bridge-limits', cpuHard: 1000, asHard: 256 * 1024 ** 3, requests })], {
      stdout: 'pipe',
      stderr: 'inherit',
    })
    expect(await proc.exited).toBe(0)
    const { replies } = JSON.parse(await new Response(proc.stdout as ReadableStream).text()) as { replies: Reply[] }
    const [cpu, memory, both] = replies.map((r): Record<string, any> => ({ status: r.status, ...r.body.error }))
    expect(cpu).toMatchObject({ status: 422, code: 'limit_unavailable', limit: 'cpuSeconds', requested: 2000, unavailable: [{ limit: 'cpuSeconds', requested: 2000 }] })
    expect(cpu.message).toBe('cpuSeconds=2000 needs a hard RLIMIT_CPU of 2001 s; this server runs under 1000 s')
    expect(memory).toMatchObject({ status: 422, code: 'limit_unavailable', limit: 'memoryBytes', requested: 512 * 1024 ** 3 })
    expect(memory.message).toBe('memoryBytes=549755813888 needs an RLIMIT_AS backstop of 2199023255552 bytes, above the hard RLIMIT_AS of 274877906944 bytes this server runs under')
    expect(both).toMatchObject({ status: 422, code: 'limit_unavailable', limit: 'cpuSeconds', requested: 1000 })
    expect(replies[3]).toMatchObject({ status: 200, body: { result: { stdout: 'within', exit: { kind: 'exited', code: 0 }, limits: { cpuSeconds: 5, memoryBytes: 1024 ** 3 } } } })
    await Bun.sleep(200)
    const ran = ['cpu', 'memory', 'both'].filter((name) => existsSync(join(project, marker(name))))
    const processes = readdirSync('/proc').filter((pid) => {
      try {
        return /^\d+$/.test(pid) && readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes(token)
      } catch {
        return false
      }
    })
    expect(ran).toEqual([])
    expect(processes).toEqual([])
    evidence('limit-unavailable', { cpu, memory, both: { status: both.status, code: both.code, limit: both.limit, requested: both.requested, unavailable: both.unavailable }, within: { status: replies[3]!.status, limits: replies[3]!.body.result.limits }, ran, processesLeft: processes.length })
  })
})

describe('pending approvals', () => {
  const ask: ApprovalHook = (request) => (request.argv[0] === 'printf' ? { decision: 'allow' } : { decision: 'pending', approvalId: `ap-${request.argv[1]!.split('.')[0]}` })
  const answer = (bridge: ToolBridge, approvalId: string, body: unknown, token?: string | null) => call(bridge, body, { path: `/approvals/${approvalId}`, token })

  test('approve: pending stores the spec and runs nothing; the host answer plus the agent confirmation run it once as a nested command', async () => {
    const { project, runtime, audit } = await setup({ bridge: { approval: ask } })
    const { agent, bridge } = await startAgent(runtime, project)
    const before = await checkpoints(runtime)
    const pending = await call(bridge, bash(['touch', 'a.txt']))
    expect(pending.status).toBe(202)
    expect(pending.body.error).toMatchObject({ code: 'approval_pending', approvalId: 'ap-a', argv: ['touch', 'a.txt'], cwd: '' })
    expect(bridge.pending()).toMatchObject([{ approvalId: 'ap-a', argv: ['touch', 'a.txt'], decision: null }])
    expect(existsSync(join(project, 'a.txt'))).toBe(false)
    expect(await checkpoints(runtime)).toBe(before)
    expect(runtime.children(agent.id)).toEqual([])

    expect(bridge.decide('ap-a', 'allow')).toBe(true)
    expect(bridge.decide('ap-a', 'deny')).toBe(false)
    const ran = await answer(bridge, 'ap-a', { confirmed: true })
    expect(ran.status).toBe(200)
    expect(existsSync(join(project, 'a.txt'))).toBe(true)
    const nested = runtime.get(ran.body.result.runId)!
    expect(nested).toMatchObject({ mode: 'command', parentRunId: agent.id, status: 'ended', postTrusted: true })
    expect(nested.preCheckpoint).not.toBeNull()
    expect(nested.postCheckpoint).not.toBeNull()
    expect(bridge.pending()).toEqual([])

    const again = await answer(bridge, 'ap-a', { confirmed: true })
    expect(rejected(again)).toMatchObject({ status: 404, code: 'approval_unknown' })
    expect(runtime.children(agent.id)).toHaveLength(1)
    await endAgent(agent)
    evidence('approve', { pending: rejected(pending), runId: ran.body.result.runId, pre: nested.preCheckpoint, post: nested.postCheckpoint, replay: rejected(again), auditTail: tail(audit, 3) })
  })

  test('deny and self-approval: a declined answer, or a confirmation the host never gave, runs nothing and says so', async () => {
    const { project, runtime } = await setup({ bridge: { approval: ask } })
    const { agent, bridge } = await startAgent(runtime, project)
    const before = await checkpoints(runtime)

    await call(bridge, bash(['touch', 'declined.txt']))
    expect(bridge.decide('ap-declined', 'deny')).toBe(true)
    const declined = await answer(bridge, 'ap-declined', { confirmed: false })
    expect(rejected(declined)).toEqual({ status: 403, code: 'approval_required', message: 'the user declined touch; nothing ran' })

    await call(bridge, bash(['touch', 'self.txt']))
    const self = await answer(bridge, 'ap-self', { confirmed: true })
    expect(rejected(self)).toMatchObject({ status: 403, code: 'approval_required' })
    expect(self.body.error!.message).toContain('no answer from the user through the host')
    expect(bridge.decide('ap-self', 'allow')).toBe(false)

    await call(bridge, bash(['touch', 'overruled.txt']))
    bridge.decide('ap-overruled', 'deny')
    const overruled = await answer(bridge, 'ap-overruled', { confirmed: true })
    expect(rejected(overruled)).toMatchObject({ status: 403, code: 'approval_required' })

    const flag = await call(bridge, bash(['touch', 'flag.txt'], { approved: true }))
    expect(rejected(flag)).toMatchObject({ status: 400, code: 'invalid_request' })
    await call(bridge, bash(['touch', 'body.txt']))
    const extra = await answer(bridge, 'ap-body', { confirmed: true, approvalId: 'ap-body' })
    expect(rejected(extra)).toMatchObject({ status: 400, code: 'invalid_request' })
    const noToken = await answer(bridge, 'ap-body', { confirmed: true }, null)
    expect(rejected(noToken)).toMatchObject({ status: 401, code: 'unauthorized' })

    expect(readdirSync(project).sort()).toEqual(['README.md'])
    expect(await checkpoints(runtime)).toBe(before)
    expect(runtime.children(agent.id)).toEqual([])
    await endAgent(agent)
    evidence('deny', { declined: rejected(declined), selfApproved: rejected(self), overruled: rejected(overruled), flag: rejected(flag), nestedRuns: 0 })
  })

  test('close drops every pending approval: none is answerable, and the run left nothing', async () => {
    const { project, runtime, audit } = await setup({ bridge: { approval: ask } })
    const { agent, bridge } = await startAgent(runtime, project)
    await call(bridge, bash(['touch', 'late.txt']))
    expect(bridge.pending()).toHaveLength(1)
    await endAgent(agent)
    expect(bridge.pending()).toEqual([])
    expect(bridge.decide('ap-late', 'allow')).toBe(false)
    expect(existsSync(bridge.socketPath)).toBe(false)
    expect(tail(audit, 1)).toEqual([{ event: 'closed', detail: 'agent run ended: exited; 1 pending approval dropped, nothing ran' }])
    expect(existsSync(join(project, 'late.txt'))).toBe(false)
  })
})
