import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { startDevice } from './device.mjs'

const worker = await readFile('.wrangler/bundle/worker.js', 'utf8')
const probe = `
import app, { ComputerDO, RuntimeDO } from './worker.js'
export { WorkspaceDO, RelayDO } from './worker.js'
function meter(Base) {
  return class extends Base {
    cursors = []
    constructor(ctx, env) {
      super(ctx, env)
      const sql = ctx.storage.sql
      const exec = sql.exec.bind(sql)
      sql.exec = (...args) => {
        const cursor = exec(...args)
        this.cursors.push(cursor)
        return cursor
      }
    }
    async cost() {
      const alarm = await this.ctx.storage.getAlarm()
      const cursors = this.cursors.splice(0)
      return { alarm, read: cursors.reduce((n, c) => n + c.rowsRead, 0), written: cursors.reduce((n, c) => n + c.rowsWritten, 0) }
    }
  }
}
export class Chat extends meter(RuntimeDO) {}
export class Owner extends meter(ComputerDO) {
  constructor(ctx, env) {
    const sql = ctx.storage.sql
    if (!sql.exec("SELECT 1 FROM sqlite_master WHERE name='chats'").toArray().length) {
      sql.exec(
        "CREATE TABLE projects(id TEXT PRIMARY KEY,name TEXT UNIQUE); INSERT INTO projects VALUES('p','Project');" +
        "CREATE TABLE pi_scope(id TEXT PRIMARY KEY,home INTEGER DEFAULT 0,trusted INTEGER DEFAULT 0,mount INTEGER DEFAULT 0);" +
        "INSERT INTO pi_scope VALUES('p',1,1,1);" +
        "CREATE TABLE chats(id TEXT PRIMARY KEY,project TEXT,title TEXT,manual INTEGER DEFAULT 0,archived INTEGER DEFAULT 0,shared INTEGER DEFAULT 0," +
        "running INTEGER DEFAULT 0,waiting INTEGER DEFAULT 0,scheduled INTEGER DEFAULT 0,prompted INTEGER DEFAULT 0,result TEXT,outcome TEXT,created INTEGER,updated INTEGER,deleted INTEGER);" +
        "WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<10000) " +
        "INSERT INTO chats(id,project,title,archived,created,updated) SELECT 'c'||i,'p','Chat',i%2,i,i FROM seq;" +
        "CREATE TABLE memories(seq INTEGER PRIMARY KEY AUTOINCREMENT,source TEXT UNIQUE,excerpt TEXT,at INTEGER,note TEXT,due INTEGER);" +
        "INSERT INTO memories(source,excerpt,at) SELECT id,'example',updated FROM chats WHERE archived=0 AND updated>2 LIMIT 50")
    }
    super(ctx, env)
  }
}
export default {
  async fetch(req, env) {
    const {pathname} = new URL(req.url)
    if (pathname === '/cost') {
      const owner = await env.COMPUTER.getByName('owner').cost()
      const chat = await env.RUNTIMES.getByName('c2').cost()
      return Response.json({owner,chat})
    }
    if (pathname === '/seed') {
      await env.RUNTIMES.getByName('c2').restore(await req.json())
      return Response.json(true)
    }
    return app.fetch(req,env)
  }
}`

async function until(read, ready) {
  for (let i = 0; i < 200; i++) {
    const value = await read()
    if (ready(value)) {return value}
    await delay(50)
  }
  assert.fail(`Timed out: ${ready}`)
}

await test('Cloud: bounded chat list, event-driven usage, idle dialog and offline settlement across restart', async (t) => {
  const email = 'owner@example.test'
  const password = crypto.randomUUID()
  const notices = []
  const options = (version) => convertV4MiniflareOptions({
    host: '127.0.0.1',
    compatibilityDate: '2026-12-01',
    compatibilityFlags: ['nodejs_compat', 'fetch_redirect_error'],
    bindings: { BANGENT_OWNER_EMAIL: email, BANGENT_OWNER_PASSWORD: password, BANGENT_PROVIDER: 'fake', BANGENT_NOTIFY_URL: 'https://push.example/', version },
    modules: [
      { type: 'ESModule', path: 'probe.js', contents: probe },
      { type: 'ESModule', path: 'worker.js', contents: worker },
    ],
    durableObjects: {
      COMPUTER: { className: 'Owner', useSQLite: true }, RUNTIMES: { className: 'Chat', useSQLite: true },
      RELAY: { className: 'RelayDO', useSQLite: true }, WORKSPACES: { className: 'WorkspaceDO', useSQLite: true },
    },
    r2Buckets: ['OBJECTS'],
    async outboundService(request) {
      if (request.url !== 'https://push.example/') {return new Response(null, { status: 403 })}
      notices.push(await request.json())
      return new Response(null, { status: 204 })
    },
  })
  const mf = new Miniflare(options('1'))
  t.after(() => mf.dispose())
  const origin = 'https://computer.example'
  const headers = { origin }
  async function json(path, body, method = body ? 'POST' : 'GET') {
    const response = await mf.dispatchFetch(origin + path, { method, headers, body: JSON.stringify(body) })
    assert.ok(response.ok, `${method} ${path}: ${response.status}`)
    if (path === '/api/auth/login') {
      headers.cookie = response.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
      headers['x-bangent-login-generation'] = response.headers.get('x-bangent-login-generation')
      headers['x-csrf-token'] = headers.cookie.match(/bangent_csrf=([^;]+)/)[1]
    }
    return response.json()
  }
  await json('/api/auth/login', { email, password })
  // Pre-upgrade instance: no Home, another project selected for global files and mirroring.
  const pi = await json('/api/settings/pi-resources?project=p')
  assert.equal(pi.trusted, true)
  assert.equal(pi.mount, false)
  assert.notEqual(pi.home, 'p')
  assert.deepEqual((await json('/api/projects')).projects.map(p => p.name), ['Project', 'Home'])
  const cost = () => json('/cost')
  const list = '/api/sessions'
  const chat = `${list}/c2`
  await cost()
  const first = await json(list)
  const page = (await cost()).owner
  assert.equal(first.sessions.length, 30)
  assert.deepEqual(first.counts, { p: 5000 })
  assert.equal(first.archivedCount, 5000)
  assert.ok(page.read < 80, JSON.stringify(page))
  assert.equal((await json('/api/projects/p/memory')).memory.sources.length, 50)
  assert.deepEqual((await json('/api/workbench')).waiting, [])
  const { session } = await json(list, { project: 'p' })
  const other = `${list}/${session.id}`
  assert.equal((await json(list)).counts.p, 5001)
  await json(other, { archived: true }, 'PATCH')
  assert.equal((await json(list)).archivedCount, 5001)
  await json(other, undefined, 'DELETE')
  assert.equal((await json(list)).archivedCount, 5000)
  await json(`${other}/restore`, {})
  const { project } = await json('/api/projects', { name: 'Other' })
  await json(other, { project: project.id, archived: false }, 'PATCH')
  assert.deepEqual((await json(list)).counts, { p: 5000, [project.id]: 1 })

  const usage = { input: 200, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 210, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }
  const jsonl = Array.from({ length: 998 }, (_, i) => JSON.stringify({
    type: 'message', id: `m${i}`, parentId: i ? `m${i - 1}` : null,
    message: i % 2 ? { role: 'assistant', content: [{ type: 'text', text: 'hello' }], timestamp: i + 1, stopReason: 'stop', provider: 'fake', model: 'fake', api: 'fake', usage }
      : { role: 'user', content: `sample ${i}`, timestamp: i + 1 },
  })).join('\n')
  await json('/seed', { jsonl })
  const stats = () => json(`${chat}/stats`)
  const imported = await stats()
  assert.equal(imported.tokens.total, 499 * 210)
  assert.equal(imported.contextUsage.tokens, 210)
  await mf.setOptions(options('2'))
  assert.equal((await json('/api/settings/pi-resources')).home, pi.home)
  assert.deepEqual(await stats(), imported)
  await cost()
  await json(`${chat}/prompt`, { text: 'tool:ask {"question":"Choose?","options":["one","two"]}' })
  const prompt = await cost()
  assert.ok(prompt.owner.read < 400, JSON.stringify(prompt))
  const { view } = await until(() => json(chat), p => p.view.running && p.view.dialogs.length)
  await until(cost, c => c.chat.alarm === null)
  const samples = []
  for (let i = 0; i < 3; i++) {
    const value = await stats()
    assert.ok(value.contextUsage.tokens > 0)
    const sample = await cost()
    samples.push(sample)
    assert.equal(sample.chat.alarm, null)
    assert.ok(sample.chat.read <= 8 && sample.owner.read <= 12, JSON.stringify(sample))
    assert.equal(sample.chat.written + sample.owner.written, 0)
  }
  await mf.setOptions(options('3'))
  await json(`${chat}/ui/${view.dialogs[0].id}`, { value: 'two' })
  const [notice] = await until(() => notices, n => n.length > 0)
  assert.equal(notice.sessionId, 'c2')
  assert.equal(notice.event, 'reply')
  const settled = await cost()
  assert.ok(settled.owner.read < 600, JSON.stringify(settled))
  assert.equal((await json(list)).sessions[0].result.id, notice.id)
  assert.equal((await json(chat)).view.running, false)
  await until(cost, c => c.chat.alarm === null)
  t.diagnostic(JSON.stringify({ page, samples, prompt, settled }))

  await t.test('quiet commands sleep until the node reports completion, without an open viewer', async (t) => {
    const tmp = await mkdtemp(join(tmpdir(), 'bangent-quiet-'))
    t.after(() => rm(tmp, { recursive: true, force: true }))
    const { code } = await json('/api/nodes/pair', {})
    const endpoint = await mf.ready
    const child = await startDevice(join(tmp, 'node'), endpoint.origin, 'quiet', code)
    t.after(() => { child.kill() })
    await until(() => json('/api/nodes'), ({ nodes }) => nodes.some(node => node.online))
    for (const op of ['bash', 'prompt']) {
      const count = notices.length
      const command = `echo working; sleep ${op === 'prompt' ? 70 : 2}; echo ${op}-finished`
      await json(`${chat}/${op}`, op === 'bash' ? { command } : { text: `tool:bash ${JSON.stringify({ command })}` })
      await until(() => json(chat), ({ view }) => view.bash?.output.includes('working') || Object.values(view.tools)
        .some(tool => tool.running && tool.partialResult?.content[0].text.includes('working')))
      const { alarm } = (await cost()).chat
      assert.ok(alarm > Date.now() + 30_000, `${op} polling instead of sleeping`)
      if (op === 'prompt') {
        // Cross both the first watchdog and the old five-second polling deadline.
        await delay(65_500)
        const waiting = await cost()
        assert.equal(waiting.chat.written, 0, JSON.stringify(waiting))
        assert.ok(waiting.chat.alarm > Date.now() + 30_000, JSON.stringify(waiting))
        // Keep the paired origin stable while restarting both Relay and Pi.
        await mf.setOptions({ ...options('4'), port: Number(endpoint.port) })
      }
      await until(() => notices, n => n.length > count)
      const { view } = await json(chat)
      assert.equal(view.running, false)
      const text = op === 'bash' ? view.messages.at(-1)?.output : view.messages.findLast(m => m.role === 'toolResult')?.content[0].text
      assert.ok(text?.includes(`${op}-finished`))
      await until(cost, c => c.chat.alarm === null)
    }
  })
})
