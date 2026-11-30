/**
 * Pi RPC spike capture. Starts a deterministic local OpenAI-compatible provider and a host
 * tool bridge on 127.0.0.1, launches the pinned Pi CLI in RPC mode with a fresh HOME, drives
 * each scenario, and writes one timeline JSONL per scenario to docs/spikes/pi-rpc/.
 *
 *   bun scripts/pi-rpc-capture.ts                 all scenarios
 *   bun scripts/pi-rpc-capture.ts stream abort    selected scenarios
 *
 * Timeline line: {"seq","ms","dir","raw"}. dir "out" lines carry Pi's stdout records unmodified,
 * "in" the exact commands written to stdin, "stderr" Pi's stderr lines, "provider" what the fake
 * provider received, "harness" what this script did or observed outside the protocol.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { copyFileSync, symlinkSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { FakeProvider } from '../packages/agent/src/fake/fake-openai'

const PI_VERSION = '1.6.1'
const repo = resolve(import.meta.dir, '..')
const piPackage = join(repo, 'node_modules/@earendil-works/pi-coding-agent')
const piCli = join(piPackage, 'dist/bundle/cli.js')
const fixtures = join(repo, 'scripts/fixtures/pi-rpc')
const outDir = join(repo, 'docs/spikes/pi-rpc')
const SESSION_ID = '7f1c2a4e-5b6d-4e8f-9a0b-1c2d3e4f5a6b'
const WAIT_MS = 20_000

type Runtime = 'node' | 'bun'
type JsonValue = null | boolean | number | string | Array<JsonValue> | Json
type Json = { [key: string]: JsonValue }

function jsonObject(value: unknown): Json {
  // Callers pass JSON.parse results or their children, so all properties are JSON values.
  if (!isObject(value)) {fail('expected a JSON object')}
  return value
}

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseObject(text: string) {
  return jsonObject(JSON.parse(text))
}
type Entry = { seq: number; ms: number; dir: 'in' | 'out' | 'stderr' | 'provider' | 'harness'; raw: unknown }

function fail(message: string): never {
  throw new Error(`pi-rpc-capture: ${message}`)
}

function checkPinnedPi() {
  if (!existsSync(piCli)) {fail(`${relative(repo, piCli)} is missing; run \`bun install\``)}
  const version = parseObject(readFileSync(join(piPackage, 'package.json'), 'utf8')).version
  if (version !== PI_VERSION) {fail(`installed Pi is ${version}, the spike is pinned to ${PI_VERSION}`)}
}

class Timeline {
  readonly entries: Array<Entry> = []
  private readonly start = performance.now()
  add(dir: Entry['dir'], raw: unknown) {
    this.entries.push({ seq: this.entries.length, ms: Math.round(performance.now() - this.start), dir, raw })
  }
  write(name: string) {
    mkdirSync(outDir, { recursive: true })
    const path = join(outDir, `${name}.jsonl`)
    writeFileSync(path, this.entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n')
    return path
  }
}

// ---------- host bridge for delegated tools ----------

type BridgeRun = (command: string) => Promise<{ output: string; exitCode: number; executor: string }>

const runWithBash = (cwd: string): BridgeRun => async (command) => {
  const run = spawnSync('bash', ['-c', command], { cwd, encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin' } })
  return { output: `${run.stdout}${run.stderr}` || '(no output)', exitCode: run.status ?? 1, executor: `host-bridge pid=${process.pid}` }
}

/** Control channel: HTTP over a Unix socket, the shape a data-directory socket would have. */
class HostBridge {
  private server?: ReturnType<typeof Bun.serve>
  constructor(
    readonly socketPath: string,
    private readonly timeline: Timeline,
    private readonly run: BridgeRun,
  ) {}
  start() {
    this.server = Bun.serve({
      unix: this.socketPath,
      fetch: async (request) => {
        const call = jsonObject(await request.json())
        if (typeof call.command !== 'string') {fail('bridge call requires a command string')}
        const reply = await this.run(call.command)
        this.timeline.add('harness', { bridge: 'executed', channel: 'unix:<sandbox>/data/bridge.sock', call, reply })
        return Response.json(reply)
      },
    })
    return this.socketPath
  }
  stop() {
    return this.server?.stop(true)
  }
}

// ---------- Pi process ----------

type Env = { home: string; workspace: string; providerUrl: string; bridgeSocket?: string }

function piEnv(env: Env) {
  const variables: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: env.home,
    TMPDIR: join(env.home, '..', 'tmp'),
    LANG: 'C.UTF-8',
    PI_OFFLINE: '1',
    PI_SKIP_VERSION_CHECK: '1',
    PI_TELEMETRY: '0',
    PI_RPC_FAKE_BASE_URL: env.providerUrl,
  }
  if (env.bridgeSocket) {variables.PI_RPC_BRIDGE_SOCKET = env.bridgeSocket}
  return variables
}

function piArgs(extra: Array<string>) {
  return ['--mode', 'rpc', '-e', join(repo, 'packages/agent/src/fake/fake-provider.ts'), '--provider', 'fake', '--model', 'fake-1', ...extra]
}

function command(runtime: Runtime, args: Array<string>, wrap: Array<string> = []) {
  const argv = [...wrap, runtime === 'node' ? 'node' : process.execPath, piCli, ...args]
  return { file: argv[0], args: argv.slice(1) }
}

class Pi {
  readonly records: Array<Json> = []
  readonly child: ChildProcessWithoutNullStreams
  readonly exited: Promise<number | null>
  private waiters: Array<() => void> = []
  private nextId = 0

  constructor(
    readonly timeline: Timeline,
    runtime: Runtime,
    args: Array<string>,
    env: Env,
    wrap: Array<string> = [],
  ) {
    const { file, args: argv } = command(runtime, args, wrap)
    this.child = spawn(file, argv, { cwd: env.workspace, env: piEnv(env), stdio: ['pipe', 'pipe', 'pipe'] })
    this.exited = new Promise((done) => {
      this.child.on('exit', (code, signal) => {
        timeline.add('harness', { exit: { code, signal } })
        this.wake()
        done(code)
      })
    })
    this.lines(this.child.stdout, (line) => {
      const record = parseObject(line)
      this.records.push(record)
      timeline.add('out', record)
      this.wake()
    })
    this.lines(this.child.stderr, (line) => timeline.add('stderr', line))
  }

  private lines(stream: NodeJS.ReadableStream, onLine: (line: string) => void) {
    const decoder = new TextDecoder()
    let buffer = ''
    stream.on('data', (chunk: Buffer) => {
      buffer += decoder.decode(chunk, { stream: true })
      let index: number
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).replace(/\r$/, '')
        buffer = buffer.slice(index + 1)
        if (line) {onLine(line)}
      }
    })
  }

  private wake() {
    const waiters = this.waiters
    this.waiters = []
    for (const waiter of waiters) {waiter()}
  }

  send(record: Json) {
    const withId = { id: `req-${++this.nextId}`, ...record }
    this.timeline.add('in', withId)
    this.child.stdin.write(JSON.stringify(withId) + '\n')
    return withId.id
  }

  async waitFor(what: string, match: (record: Json) => boolean, from = 0, timeoutMs = WAIT_MS): Promise<Json> {
    const deadline = Date.now() + timeoutMs
    let cursor = from
    for (;;) {
      while (cursor < this.records.length) {
        const record = this.records[cursor++]
        if (match(record)) {return record}
      }
      if (this.child.exitCode !== null || this.child.signalCode !== null) {fail(`Pi exited while waiting for ${what}`)}
      if (Date.now() > deadline) {fail(`timed out after ${timeoutMs} ms waiting for ${what}`)}
      await new Promise<void>((done) => {
        this.waiters.push(done)
        setTimeout(done, 200)
      })
    }
  }

  async request(record: Json) {
    const id = this.send(record)
    const response = await this.waitFor(`response to ${record.type}`, (r) => r.type === 'response' && r.id === id)
    if (response.success !== true) {fail(`${record.type} failed: ${JSON.stringify(response)}`)}
    return response
  }

  async prompt(message: string) {
    const from = this.records.length
    await this.request({ type: 'prompt', message })
    return this.waitFor('agent_settled', (r) => r.type === 'agent_settled', from)
  }

  async close() {
    this.child.stdin.end()
    const timer = setTimeout(() => this.child.kill('SIGKILL'), 10_000)
    await this.exited
    clearTimeout(timer)
  }
}

// ---------- scenario environment ----------

class Sandbox {
  readonly root = mkdtempSync(join(tmpdir(), 'pi-rpc-spike-'))
  readonly home = join(this.root, 'home')
  readonly workspace = join(this.root, 'workspace')
  readonly hostWorkspace = join(this.root, 'host-workspace')
  readonly data = join(this.root, 'data')
  constructor() {
    for (const dir of [this.home, this.workspace, this.hostWorkspace, this.data, join(this.root, 'tmp')]) {mkdirSync(dir)}
  }
  /** Replace sandbox paths so records are comparable across runs. */
  scrub(value: string) {
    const encodedRoot = this.root.replace(/^\//, '').replaceAll(/[/\\:]/g, '-')
    return value.split(this.root).join('<sandbox>').split(encodedRoot).join('<sandbox>').split(repo).join('<repo>')
  }
  tree(dir: string): Array<{ path: string; mode: string; bytes: number }> {
    if (!existsSync(dir)) {return []}
    return readdirSync(dir, { recursive: true, encoding: 'utf8' })
      .sort()
      .map((path) => {
        const stat = statSync(join(dir, path))
        return { path, mode: (stat.mode & 0o7777).toString(8), bytes: stat.isDirectory() ? -1 : stat.size }
      })
  }
  dispose() {
    rmSync(this.root, { recursive: true, force: true })
  }
}

async function withScenario(name: string, run: (ctx: { timeline: Timeline; box: Sandbox; provider: FakeProvider; providerUrl: string }) => Promise<void>) {
  const timeline = new Timeline()
  const box = new Sandbox()
  const provider = new FakeProvider()
  const providerUrl = provider.start()
  provider.attach(timeline)
  timeline.add('harness', { scenario: name, pi: PI_VERSION, sandbox: '<sandbox>', home: '<sandbox>/home', cwd: '<sandbox>/workspace' })
  try {
    await run({ timeline, box, provider, providerUrl })
  } finally {
    provider.stop()
    for (const entry of timeline.entries) {entry.raw = JSON.parse(box.scrub(JSON.stringify(entry.raw)))}
    const path = timeline.write(name)
    box.dispose()
    process.stdout.write(`${name}: ${timeline.entries.length} lines -> ${relative(repo, path)}\n`)
  }
}

// ---------- scenarios ----------

const scenarios = {
  /** Q1 + Q2a: text, built-in bash tool with a side effect, provider error. */
  async stream() {
    await streamScenario('stream', 'node')
  },

  /** Q2b: built-ins disabled; a `bash` override delegates to the host bridge. */
  async delegate() {
    await withScenario('delegate', async ({ timeline, box, providerUrl }) => {
      const bridge = new HostBridge(join(box.data, 'bridge.sock'), timeline, runWithBash(box.hostWorkspace))
      const bridgeSocket = bridge.start()
      try {
        const pi = new Pi(timeline, 'node', piArgs(['--no-session', '--no-builtin-tools', '-e', join(fixtures, 'bridge-tool.ts')]), { home: box.home, workspace: box.workspace, providerUrl, bridgeSocket })
        await pi.request({ type: 'get_state' })
        await pi.prompt("Write a file. [[bash: printf 'written by host' > side-effect.txt && echo wrote]]")
        await pi.close()
        timeline.add('harness', {
          sideEffect: {
            'workspace/side-effect.txt (Pi cwd)': existsSync(join(box.workspace, 'side-effect.txt')),
            'host-workspace/side-effect.txt (bridge cwd)': existsSync(join(box.hostWorkspace, 'side-effect.txt'))
              ? readFileSync(join(box.hostWorkspace, 'side-effect.txt'), 'utf8')
              : false,
          },
        })
      } finally {
        await bridge.stop()
      }
    })
  },

  /** Q2d: built-in `write` creates a file in Pi's cwd without a host callback. */
  async write() {
    await withScenario('write', async ({ timeline, box, providerUrl }) => {
      const pi = new Pi(timeline, 'node', piArgs(['--no-session']), { home: box.home, workspace: box.workspace, providerUrl })
      await pi.prompt('Create a file. [[write: notes/written.txt|written by pi write]]')
      const path = join(box.workspace, 'notes/written.txt')
      timeline.add('harness', { sideEffect: { 'workspace/notes/written.txt (Pi cwd)': existsSync(path) ? readFileSync(path, 'utf8') : false } })
      await pi.close()
    })
  },

  /** LocalExecutor was removed; run the original probe against its last revision. */
  async executor() {
    const revision = 'ddadb6ecd24358d26041e2ea946d65d7dd790405'
    const root = mkdtempSync(join(tmpdir(), 'pi-rpc-executor-'))
    const timeline = join(root, 'docs/spikes/pi-rpc/executor.jsonl')
    try {
      const archive = execFileSync('git', ['archive', revision, 'packages/server/src', 'scripts/fixtures/pi-rpc', 'scripts/pi-rpc-capture.ts'], { cwd: repo })
      execFileSync('tar', ['-x', '-C', root], { input: archive })
      symlinkSync(join(repo, 'node_modules'), join(root, 'node_modules'), 'dir')
      const child = Bun.spawn([process.execPath, 'scripts/pi-rpc-capture.ts', 'executor'], { cwd: root, stdio: ['inherit', 'inherit', 'inherit'] })
      const code = await child.exited
      if (code !== 0) {fail(`historical executor capture exited with code ${code}`)}
    } finally {
      if (existsSync(timeline)) {
        mkdirSync(outDir, { recursive: true })
        copyFileSync(timeline, join(outDir, 'executor.jsonl'))
      }
      rmSync(root, { recursive: true, force: true })
    }
  },

  /** Q4: what a bare `--version` writes into a fresh HOME. */
  async 'version-home'() {
    await withScenario('version-home', async ({ timeline, box, providerUrl }) => {
      timeline.add('harness', { homeBefore: box.tree(box.home) })
      const { file, args } = command('node', ['--version'])
      timeline.add('harness', { run: 'node <repo>/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js --version' })
      const run = spawnSync(file, args, { cwd: box.workspace, env: piEnv({ home: box.home, workspace: box.workspace, providerUrl }), encoding: 'utf8' })
      for (const line of run.stdout.split('\n').filter(Boolean)) {timeline.add('harness', { stdout: line })}
      for (const line of run.stderr.split('\n').filter(Boolean)) {timeline.add('stderr', line)}
      timeline.add('harness', { exit: run.status, homeAfter: box.tree(box.home), homeFiles: homeFileContents(box) })
    })
  },

  /** Q2c: built-in bash gated by an extension `tool_call` hook; the host denies over extension UI. */
  async approval() {
    await withScenario('approval', async ({ timeline, box, providerUrl }) => {
      const pi = new Pi(timeline, 'node', piArgs(['--no-session', '-e', join(fixtures, 'approval-gate.ts')]), { home: box.home, workspace: box.workspace, providerUrl })
      const from = pi.records.length
      await pi.request({ type: 'prompt', message: "Write a file. [[bash: printf 'should not exist' > denied.txt]]" })
      const ask = await pi.waitFor('confirm request', (r) => r.type === 'extension_ui_request' && r.method === 'confirm', from)
      const reply = { type: 'extension_ui_response', id: ask.id, confirmed: false }
      timeline.add('in', reply)
      pi.child.stdin.write(JSON.stringify(reply) + '\n')
      await pi.waitFor('agent_settled', (r) => r.type === 'agent_settled', from)
      timeline.add('harness', { sideEffect: { 'workspace/denied.txt (Pi cwd)': existsSync(join(box.workspace, 'denied.txt')) } })
      await pi.close()
    })
  },

  /** Q3a: abort while text streams, then abort while built-in bash runs. */
  async abort() {
    await withScenario('abort', async ({ timeline, box, providerUrl }) => {
      const pi = new Pi(timeline, 'node', piArgs(['--no-session']), { home: box.home, workspace: box.workspace, providerUrl })
      let from = pi.records.length
      await pi.request({ type: 'prompt', message: 'Stream slowly. [[slow]]' })
      await pi.waitFor('third text_delta', (() => {
        let seen = 0
        return (r: Json) => r.type === 'message_update' && jsonObject(r.assistantMessageEvent).type === 'text_delta' && ++seen === 3
      })(), from)
      await pi.request({ type: 'abort' })
      await pi.waitFor('agent_settled after abort', (r) => r.type === 'agent_settled', from)
      await pi.request({ type: 'get_state' })
      await pi.request({ type: 'get_messages' })

      from = pi.records.length
      await pi.request({ type: 'prompt', message: 'Run a long command. [[bash: sleep 5 && echo late > late.txt]]' })
      await pi.waitFor('tool_execution_start', (r) => r.type === 'tool_execution_start', from)
      await delay(300)
      const pids = spawnSync('pgrep', ['-f', 'sleep 5 && echo late'], { encoding: 'utf8' }).stdout.trim()
      timeline.add('harness', { beforeAbort: { sleepProcessRunning: pids.length > 0 } })
      await pi.request({ type: 'abort' })
      await pi.waitFor('agent_settled after tool abort', (r) => r.type === 'agent_settled', from)
      await delay(5500)
      timeline.add('harness', {
        afterAbort: {
          sleepProcessRunning: spawnSync('pgrep', ['-f', 'sleep 5 && echo late'], { encoding: 'utf8' }).stdout.trim().length > 0,
          lateFileCreated: existsSync(join(box.workspace, 'late.txt')),
        },
      })
      await pi.request({ type: 'get_state' })
      await pi.close()
    })
  },

  /** Q3b: SIGKILL Pi mid-stream, reopen with the same --session-id. */
  async 'crash-resume'() {
    await withScenario('crash-resume', async ({ timeline, box, providerUrl }) => {
      const sessionDir = join(box.root, 'sessions')
      const args = piArgs(['--session-dir', sessionDir, '--session-id', SESSION_ID])
      const env = { home: box.home, workspace: box.workspace, providerUrl }

      const first = new Pi(timeline, 'node', args, env)
      await first.request({ type: 'get_state' })
      await first.prompt('Remember the word heron.')
      const from = first.records.length
      await first.request({ type: 'prompt', message: 'Now stream a long answer. [[slow]]' })
      await first.waitFor('fifth text_delta', (() => {
        let seen = 0
        return (r: Json) => r.type === 'message_update' && jsonObject(r.assistantMessageEvent).type === 'text_delta' && ++seen === 5
      })(), from)
      first.child.kill('SIGKILL')
      timeline.add('harness', { sent: 'SIGKILL to Pi mid-stream' })
      await first.exited
      timeline.add('harness', { sessionFilesAfterKill: sessionFiles(sessionDir, box) })

      const second = new Pi(timeline, 'node', args, env)
      await second.request({ type: 'get_state' })
      await second.request({ type: 'get_messages' })
      await second.prompt('Which word did I ask you to remember?')
      await second.request({ type: 'get_state' })
      await second.close()
      timeline.add('harness', { sessionFilesAfterResume: sessionFiles(sessionDir, box) })
    })
  },

  /** Q4: fresh HOME, no agent config, traced with strace. */
  async 'clean-home'() {
    if (spawnSync('strace', ['-V']).status !== 0) {fail('strace is required for clean-home')}
    await withScenario('clean-home', async ({ timeline, box, providerUrl }) => {
      timeline.add('harness', { homeBefore: box.tree(box.home) })
      const trace = join(box.root, 'strace.txt')
      const wrap = ['strace', '-f', '-qq', '-s', '512', '-e', 'trace=%file,connect', '-o', trace]
      const pi = new Pi(timeline, 'node', piArgs([]), { home: box.home, workspace: box.workspace, providerUrl }, wrap)
      await pi.request({ type: 'get_state' })
      await pi.prompt('Say hello.')
      await pi.close()
      timeline.add('harness', { homeAfter: box.tree(box.home) })
      timeline.add('harness', { homeFiles: homeFileContents(box) })
      timeline.add('harness', { strace: summarizeTrace(readFileSync(trace, 'utf8'), box) })
    })
  },

  /** Q5: Node vs Bun startup and behavior. */
  async runtimes() {
    const results: Json = {}
    for (const runtime of ['node', 'bun'] as const) {
      const version = spawnSync(runtime === 'node' ? 'node' : process.execPath, ['--version'], { encoding: 'utf8' }).stdout.trim()
      const versionMs: Array<number> = []
      for (let i = 0; i < 5; i++) {
        const box = new Sandbox()
        const { file, args } = command(runtime, ['--version'])
        const t0 = performance.now()
        const run = spawnSync(file, args, { cwd: box.workspace, env: piEnv({ home: box.home, workspace: box.workspace, providerUrl: 'http://127.0.0.1:9/v1' }), encoding: 'utf8' })
        versionMs.push(Math.round(performance.now() - t0))
        if (run.status !== 0) {fail(`${runtime} --version failed: ${run.stderr}`)}
        results[`${runtime}PiVersion`] = run.stdout.trim()
        box.dispose()
      }
      const readyMs: Array<number> = []
      const firstDeltaMs: Array<number> = []
      for (let i = 0; i < 5; i++) {
        {
          const timeline = new Timeline()
          const box = new Sandbox()
          const provider = new FakeProvider()
          const providerUrl = provider.start()
          try {
            const t0 = performance.now()
            const pi = new Pi(timeline, runtime, piArgs(['--no-session']), { home: box.home, workspace: box.workspace, providerUrl })
            await pi.request({ type: 'get_state' })
            readyMs.push(Math.round(performance.now() - t0))
            const t1 = performance.now()
            pi.send({ type: 'prompt', message: 'Say hello.' })
            await pi.waitFor('text_delta', (r) => r.type === 'message_update' && jsonObject(r.assistantMessageEvent).type === 'text_delta')
            firstDeltaMs.push(Math.round(performance.now() - t1))
            await pi.waitFor('agent_settled', (r) => r.type === 'agent_settled')
            await pi.close()
          } finally {
            provider.stop()
            box.dispose()
          }
        }
      }
      results[runtime] = { runtimeVersion: version, versionMs, readyMs, firstDeltaMs, medianVersionMs: median(versionMs), medianReadyMs: median(readyMs), medianFirstDeltaMs: median(firstDeltaMs) }
    }
    await streamScenario('stream.bun', 'bun')
    const types = {
      node: eventTypes(join(outDir, 'stream.jsonl')),
      bun: eventTypes(join(outDir, 'stream.bun.jsonl')),
    }
    results.eventTypes = types
    results.sameEventSequence = JSON.stringify(types.node) === JSON.stringify(types.bun)
    mkdirSync(outDir, { recursive: true })
    writeFileSync(join(outDir, 'runtimes.json'), JSON.stringify(results, null, 2) + '\n')
    process.stdout.write(`runtimes -> ${relative(repo, join(outDir, 'runtimes.json'))}\n`)
  },
}

async function streamScenario(name: string, runtime: Runtime) {
  await withScenario(name, async ({ timeline, box, providerUrl }) => {
    const pi = new Pi(timeline, runtime, piArgs(['--no-session']), { home: box.home, workspace: box.workspace, providerUrl })
    await pi.request({ type: 'get_state' })
    await pi.prompt("Write a file. [[bash: printf 'written by pi' > side-effect.txt && echo wrote]]")
    timeline.add('harness', {
      sideEffect: {
        'workspace/side-effect.txt (Pi cwd)': existsSync(join(box.workspace, 'side-effect.txt')) ? readFileSync(join(box.workspace, 'side-effect.txt'), 'utf8') : false,
      },
    })
    await pi.request({ type: 'set_auto_retry', enabled: false })
    await pi.prompt('Trigger an error. [[http:500]]')
    await pi.close()
  })
}

function sessionFiles(dir: string, box: Sandbox) {
  if (!existsSync(dir)) {return []}
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('.jsonl'))
    .map((path) => ({
      path,
      entries: readFileSync(join(dir, path), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => parseObject(box.scrub(line))),
    }))
}

/** File contents under HOME, except values of anything that looks like a credential. */
function homeFileContents(box: Sandbox) {
  return box
    .tree(box.home)
    .filter((entry) => entry.bytes >= 0)
    .map(({ path }) => {
      const text = readFileSync(join(box.home, path), 'utf8')
      if (!path.endsWith('auth.json')) {return { path, content: box.scrub(text) }}
      const parsed = parseObject(text)
      return { path, keys: Object.keys(parsed), note: 'values withheld; only keys recorded' }
    })
}

function summarizeTrace(trace: string, box: Sandbox) {
  const realHome = process.env.HOME ?? ''
  const underHome = new Map<string, Set<string>>()
  const realHomeOutsideRepo = new Set<string>()
  const connects = new Set<string>()
  for (const line of trace.split('\n')) {
    const call = /^\d+\s+(\w+)\((.*)\)\s+=\s+(-?\d+|\?)(.*)$/.exec(line)
    if (!call) {continue}
    const [, name, args, ret, rest] = call
    if (name === 'connect') {
      const inet = /sin6?_addr=inet_(?:addr|pton)\([^"]*"([^"]+)"\)/.exec(args) ?? /inet_pton\(AF_INET6?, "([^"]+)"/.exec(args)
      const port = /sin6?_port=htons\((\d+)\)/.exec(args)
      const unix = /sun_path="([^"]+)"/.exec(args)
      connects.add(unix ? `unix:${box.scrub(unix[1])}` : inet ? `${inet[1]}:${port?.[1]}` : args.slice(0, 80))
      continue
    }
    for (const [, path] of args.matchAll(/"([^"]*)"/g)) {
      if (path.startsWith(box.home)) {
        const flags = /O_[A-Z|_]+/.exec(args)?.[0] ?? ''
        const kind = `${name}${flags ? ` ${flags}` : ''} = ${ret === '-1' ? rest.trim().split(' ')[0] : 'ok'}`
        const key = box.scrub(path)
        const kinds = underHome.get(key)
        if (kinds) {kinds.add(kind)} else {underHome.set(key, new Set([kind]))}
      } else if (realHome && path.startsWith(realHome + '/') && !path.startsWith(repo)) {
        realHomeOutsideRepo.add(path.replace(realHome, '$REAL_HOME'))
      }
    }
  }
  return {
    pathsUnderSandboxHome: Object.fromEntries([...underHome].sort(([a], [b]) => a.localeCompare(b)).map(([path, kinds]) => [path, [...kinds].sort()])),
    realHomePathsOutsideRepo: [...realHomeOutsideRepo].sort(),
    connect: [...connects].sort(),
  }
}

function eventTypes(path: string) {
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => parseObject(line))
    .filter((entry) => entry.dir === 'out')
    .map((entry) => {
      const raw = jsonObject(entry.raw)
      if (raw.type === 'response') {return `response:${raw.command}`}
      if (raw.type === 'message_update') {return `message_update:${jsonObject(raw.assistantMessageEvent).type}`}
      if (raw.type === 'message_start' || raw.type === 'message_end') {return `${raw.type}:${jsonObject(raw.message).role}`}
      return String(raw.type)
    })
}

const median = (values: Array<number>) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]

async function main() {
  checkPinnedPi()
  const wanted = process.argv.slice(2)
  const byName = new Map(Object.entries(scenarios))
  const unknown = wanted.filter((name) => !byName.has(name))
  if (unknown.length) {fail(`unknown scenario ${unknown.join(', ')}; choose from ${Object.keys(scenarios).join(', ')}`)}
  for (const name of wanted.length ? wanted : byName.keys()) {
    const scenario = byName.get(name) ?? fail(`unknown scenario ${name}`)
    await scenario()
  }
}

await main()
