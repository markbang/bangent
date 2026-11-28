import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type Layer, LayerError, Layers } from '../../server/layer'
import type { ApprovalHook, LocalRuntime, RuntimeStart, ToolBridge } from '../../server/runtime'
import { write } from '../workspace/helpers'
import { cleanup, open, tempBase } from '../runtime/helpers'

afterEach(cleanup)

type Reply = { status: number; body: { ok: boolean; result?: any; error?: { code: string; message: string } } }

async function call(bridge: ToolBridge, tool: string, args: Record<string, unknown>): Promise<Reply> {
  const response = await fetch('http://bridge/tools', {
    unix: bridge.socketPath,
    method: 'POST',
    headers: { authorization: `Bearer ${bridge.token}` },
    body: JSON.stringify({ tool, args }),
  })
  return { status: response.status, body: await response.json() }
}

const sh = async (bridge: ToolBridge, script: string, extra: Record<string, unknown> = {}) => {
  const reply = await call(bridge, 'bash', { argv: ['sh', '-c', script], ...extra })
  if (!reply.body.ok) throw new Error(`bash failed: ${JSON.stringify(reply.body.error)}`)
  return reply.body.result as { runId: string; exit: { kind: string; code?: number }; stdout: string; stderr: string }
}

const allowAll: ApprovalHook = () => ({ decision: 'allow' })
const agentSpec: RuntimeStart['spec'] = { argv: ['sh', '-c', 'exec cat'], cwd: '', stdin: 'pipe', limits: { timeoutMs: 0 } }
const evidence = (group: string, data: unknown) => console.log(`layer-${group}:`, JSON.stringify(data))

async function setup() {
  const { base, data } = tempBase()
  const main = join(base, 'main')
  mkdirSync(main)
  write(main, { 'README.md': 'main readme\n', 'src/app.ts': 'export const a = 1\n', 'old/x.txt': 'x\n', 'old/y.txt': 'y\n' })
  const layers = new Layers(main, join(base, 'layers'))
  const runtime = await open(data, { bridge: { approval: allowAll } })
  return { base, main, layers, runtime }
}

async function startChat(runtime: LocalRuntime, layers: Layers, chatId: string) {
  const layer = layers.of(chatId)
  layer.ensure()
  const agent = await runtime.start({ workspace: chatId, projectRoot: layer.root, holder: chatId, mode: 'agent-host', layer, spec: agentSpec })
  return { layer, agent, bridge: agent.bridge! }
}

const listed = (layer: Layer) => layer.changes().map(({ path, kind, dir, conflict }) => `${kind} ${path}${dir ? '/' : ''}${conflict ? ' conflict' : ''}`)
const read = (dir: string, path: string) => readFileSync(join(dir, path), 'utf8')

describe.if(process.platform === 'linux')('a chat on a layer over the main folder', () => {
  test('the server can run commands on layers here', async () => {
    const { layers } = await setup()
    expect(await layers.probe()).toBeUndefined()
  })

  test('a command sees the main folder with the chat’s changes on top, at the main folder’s own path; main does not change', async () => {
    const { main, layers, runtime } = await setup()
    const { layer, bridge } = await startChat(runtime, layers, 'chat-a')
    const first = await sh(bridge, `pwd; cat README.md; echo new > new.txt; rm old/x.txt; echo 'export const b = 2' >> src/app.ts; id -u; grep CapEff /proc/self/status`)
    expect(first.exit).toEqual({ kind: 'exited', code: 0 })
    expect(first.stdout.split('\n')).toEqual([main, 'main readme', String(process.getuid!()), 'CapEff:\t0000000000000000', ''])

    expect(readdirSync(main).sort()).toEqual(['README.md', 'old', 'src'])
    expect(read(main, 'old/x.txt')).toBe('x\n')
    expect(read(main, 'src/app.ts')).toBe('export const a = 1\n')

    const second = await sh(bridge, 'cat new.txt src/app.ts; ls old')
    expect(second.stdout).toBe('new\nexport const a = 1\nexport const b = 2\ny.txt\n')
    expect((await call(bridge, 'read', { path: 'new.txt' })).body.result.content).toBe('new\n')
    expect((await call(bridge, 'read', { path: join(main, 'old/x.txt') })).body.error?.code).toBe('file_not_found')
    expect(listed(layer)).toEqual(['added new.txt', 'deleted old/x.txt', 'modified src/app.ts'])
    evidence('view', { pwd: first.stdout.split('\n')[0], main: readdirSync(main).sort(), upper: readdirSync(layer.upper).sort(), changes: listed(layer) })
  })

  test('file tools read and write the same view, and a command can start in a directory only the chat has', async () => {
    const { main, layers, runtime } = await setup()
    const { layer, bridge } = await startChat(runtime, layers, 'chat-a')
    expect((await call(bridge, 'write', { path: 'docs/guide/intro.md', content: '# Intro\n' })).body.ok).toBe(true)
    expect((await call(bridge, 'edit', { path: 'README.md', oldText: 'main', newText: 'chat' })).body.ok).toBe(true)
    expect(read(main, 'README.md')).toBe('main readme\n')
    expect(existsSync(join(main, 'docs'))).toBe(false)
    const inDocs = await sh(bridge, 'pwd; cat intro.md ../../README.md', { cwd: 'docs/guide' })
    expect(inDocs.stdout).toBe(`${join(main, 'docs/guide')}\n# Intro\nchat readme\n`)

    await sh(bridge, 'rm -r old')
    expect((await call(bridge, 'write', { path: 'old/fresh.txt', content: 'fresh\n' })).body.ok).toBe(true)
    expect((await sh(bridge, 'ls old')).stdout).toBe('fresh.txt\n')
    expect(listed(layer)).toEqual(['modified README.md', 'added docs/', 'modified old/'])
  })

  test('two chats run side by side, each seeing only its own changes', async () => {
    const { main, layers, runtime } = await setup()
    const a = await startChat(runtime, layers, 'chat-a')
    const b = await startChat(runtime, layers, 'chat-b')
    const [ra, rb] = await Promise.all([sh(a.bridge, 'echo from-a > notes.txt; sleep 0.3; cat notes.txt'), sh(b.bridge, 'echo from-b > notes.txt; sleep 0.3; cat notes.txt')])
    expect([ra.stdout, rb.stdout]).toEqual(['from-a\n', 'from-b\n'])
    expect(existsSync(join(main, 'notes.txt'))).toBe(false)
    expect((await call(a.bridge, 'read', { path: 'notes.txt' })).body.result.content).toBe('from-a\n')
    expect((await call(b.bridge, 'read', { path: 'notes.txt' })).body.result.content).toBe('from-b\n')
  })

  test('apply lands a chat’s changes in main; a path main changed too since is a conflict until overwritten or discarded', async () => {
    const { main, layers, runtime } = await setup()
    const a = await startChat(runtime, layers, 'chat-a')
    const b = await startChat(runtime, layers, 'chat-b')
    await call(a.bridge, 'edit', { path: 'src/app.ts', oldText: '1', newText: '10' })
    await sh(a.bridge, 'rm old/x.txt; mkdir -p lib && echo lib > lib/index.ts')
    await call(b.bridge, 'edit', { path: 'src/app.ts', oldText: '1', newText: '20' })
    await call(b.bridge, 'write', { path: 'b.txt', content: 'b\n' })

    expect((await a.layer.apply()).map((c) => c.path)).toEqual(['lib', 'old/x.txt', 'src/app.ts'])
    expect(read(main, 'src/app.ts')).toBe('export const a = 10\n')
    expect(read(main, 'lib/index.ts')).toBe('lib\n')
    expect(existsSync(join(main, 'old/x.txt'))).toBe(false)
    expect(listed(a.layer)).toEqual([])
    expect((await sh(a.bridge, 'cat src/app.ts; ls old')).stdout).toBe('export const a = 10\ny.txt\n')

    expect(listed(b.layer)).toEqual(['added b.txt', 'modified src/app.ts conflict'])
    const refused = await b.layer.apply().catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(LayerError)
    expect((refused as LayerError).code).toBe('layer_conflict')
    expect((refused as LayerError).conflicts.map((c) => c.path)).toEqual(['src/app.ts'])
    expect(read(main, 'src/app.ts')).toBe('export const a = 10\n')
    expect(existsSync(join(main, 'b.txt'))).toBe(false)

    await b.layer.apply(['b.txt'])
    expect(read(main, 'b.txt')).toBe('b\n')
    await b.layer.apply(['src/app.ts'], { overwrite: true })
    expect(read(main, 'src/app.ts')).toBe('export const a = 20\n')

    const c = await startChat(runtime, layers, 'chat-c')
    await call(c.bridge, 'edit', { path: 'README.md', oldText: 'main', newText: 'chat' })
    writeFileSync(join(main, 'README.md'), 'edited by hand\n')
    expect(listed(c.layer)).toEqual(['modified README.md conflict'])
    c.layer.discard(['README.md'])
    expect(listed(c.layer)).toEqual([])
    expect((await call(c.bridge, 'read', { path: 'README.md' })).body.result.content).toBe('edited by hand\n')
  })

  test('a directory removed and made again replaces main’s as a whole when applied', async () => {
    const { main, layers, runtime } = await setup()
    const { layer, bridge } = await startChat(runtime, layers, 'chat-a')
    await sh(bridge, 'rm -r old && mkdir old && echo n > old/n.txt')
    expect((await sh(bridge, 'ls old')).stdout).toBe('n.txt\n')
    expect(listed(layer)).toEqual(['modified old/'])
    await layer.apply()
    expect(readdirSync(join(main, 'old'))).toEqual(['n.txt'])
    expect(listed(layer)).toEqual([])
  })

  test('each command is checkpointed in the layer: a rewind takes the chat back, deletions included, and main is untouched', async () => {
    const { main, layers, runtime } = await setup()
    const { layer, agent, bridge } = await startChat(runtime, layers, 'chat-a')
    await sh(bridge, 'rm README.md')
    const second = await sh(bridge, 'echo gen > gen.txt; echo more >> src/app.ts')
    expect(listed(layer)).toEqual(['deleted README.md', 'added gen.txt', 'modified src/app.ts'])
    agent.stdin!.end()
    await agent.exit

    await runtime.rewind(second.runId, 'before')
    expect(listed(layer)).toEqual(['deleted README.md'])
    await runtime.rewind(second.runId, 'after')
    expect(listed(layer)).toEqual(['deleted README.md', 'added gen.txt', 'modified src/app.ts'])
    expect(readdirSync(main).sort()).toEqual(['README.md', 'old', 'src'])
    expect(read(main, 'src/app.ts')).toBe('export const a = 1\n')
  })
})
