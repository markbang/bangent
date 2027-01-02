import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'

const worker = await readFile('.wrangler/bundle/worker.js', 'utf8')
// Start with the previous schema, not a database populated via the new counters.
// Read the actual workerd cursors after consumption (including Computer FS).
const probe = `
import { WorkspaceDO } from './worker.js'
export class Meter extends WorkspaceDO {
  constructor(ctx, env) {
    const sql = ctx.storage.sql
    if (ctx.id.name === 'old' && !sql.exec("SELECT 1 FROM sqlite_master WHERE name='manifest'").toArray().length) {
      sql.exec(\`CREATE TABLE manifest(path TEXT PRIMARY KEY,hash TEXT,size INTEGER,executable INTEGER,revision INTEGER,source TEXT);
        CREATE INDEX blobs ON manifest(hash);
        CREATE TABLE placements(hash TEXT PRIMARY KEY,kind TEXT,node TEXT,storage TEXT);
        WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<10000)
        INSERT INTO manifest SELECT 'bulk/'||i||'/f.txt',printf('%064x',i),iif(i=1,300000,12),0,0,iif(i<=80,'import','') FROM seq;
        INSERT INTO placements VALUES(printf('%064x',1),'volume','device','disk')\`)
    }
    const cursors = []
    const exec = sql.exec.bind(sql)
    sql.exec = (...args) => {
      const cursor = exec(...args)
      cursors.push(cursor)
      return cursor
    }
    super(ctx, env)
    this.cursors = cursors
  }
  async legacyFiles() {
    for (let i=0; i<100; i++) {
      const data = new TextEncoder().encode('old skill '+i)
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data)).toHex()
      await this.legacy.fs.writeFile('/'+hash, data)
      this.ctx.storage.sql.exec("INSERT INTO manifest VALUES(?,?,?,0,0,'')", '.pi/agent/skills/'+i+'/SKILL.md', hash, data.length)
    }
    this.ctx.storage.sql.exec('UPDATE head SET version=version+1')
  }
  async sweep() {
    this.ctx.storage.sql.exec('UPDATE unused SET since=0')
    this.cost()
    await this.alarm()
  }
  legacyWrite() {
    this.ctx.storage.sql.exec("DELETE FROM manifest WHERE path='bulk/1/f.txt'; UPDATE head SET version=version+1")
  }
  cost() {
    const statements = this.cursors.length
    let read = 0, written = 0
    for (const cursor of this.cursors) {
      read += cursor.rowsRead
      written += cursor.rowsWritten
    }
    this.cursors.length = 0
    return {read,written,statements}
  }
}
export default {
  async fetch(request, env) {
    const { method, args, scope = 'old' } = await request.json()
    const ws = env.WORKSPACES.getByName(scope)
    try {
      if (method === 'write') args[1] = new TextEncoder().encode(args[1])
      if (method === 'stage') args[3] = new TextEncoder().encode(args[3])
      let value
      if (method === 'legacyStages') {
        for (const {path, data} of args[1]) await ws.stage(args[0], path, 0, Uint8Array.fromBase64(data))
      } else {
        value = await ws[method](...args)
      }
      if (method === 'readBatch') value = value.map(data => data && new TextDecoder().decode(data))
      if (value?.files && Array.isArray(value.files)) {
        value.length = value.files.length
        value.files = value.files.filter(f => !f.path.startsWith('bulk/'))
      }
      if (value instanceof Uint8Array) value = new TextDecoder().decode(value)
      return Response.json({value, cost:await ws.cost()})
    } catch (e) {
      return Response.json({error:e.message, cost:await ws.cost()})
    }
  }
}`

function options(restart = false) {
  return convertV4MiniflareOptions({
    host: '127.0.0.1',
    compatibilityDate: '2026-12-01',
    compatibilityFlags: ['nodejs_compat', 'fetch_redirect_error'],
    modules: [
      { type: 'ESModule', path: 'meter.js', contents: probe },
      { type: 'ESModule', path: 'worker.js', contents: worker },
    ],
    durableObjects: { WORKSPACES: { className: 'Meter', useSQLite: true } },
    bindings: {
      RESTART: String(restart),
      BANGENT_S3_URL: 'https://storage.example/bucket',
      BANGENT_S3_KEY: 'test',
      BANGENT_S3_SECRET: crypto.randomUUID(),
      BANGENT_S3_REGION: 'us-east-1',
    },
    outboundService: (request) => {
      if (new URL(request.url).origin !== 'https://storage.example') {
        return new Response(null, { status: 403 })
      }
      return new Response('content', { headers: { 'content-length': '7' } })
    },
  })
}

async function file(path, text = '') {
  const data = new TextEncoder().encode(text)
  const hash = Buffer.from(await crypto.subtle.digest('SHA-256', data)).toString('hex')
  return { path, hash, size: data.length }
}

await test('Workspace: 10k legacy files, metered RPCs, atomic changes and cold recovery', async (t) => {
  const mf = new Miniflare(options())
  t.after(() => mf.dispose())
  const costs = {}
  async function call(method, args = [], reads = 32, label = method, writes = 32) {
    const res = await mf.dispatchFetch('https://workspace.example/', { method: 'POST', body: JSON.stringify({ method, args }) })
    assert.equal(res.status, 200)
    const { value, cost, error } = await res.json()
    if (error) {
      throw new Error(error)
    }
    costs[label] = cost.read
    assert.ok(cost.read <= reads && cost.written <= writes, `${label}: ${JSON.stringify(cost)}`)
    if (method === 'manifest') {
      assert.ok(cost.statements <= 4, 'one placement lookup per file')
    }
    return value
  }
  const migration = await call('cost')
  assert.ok(migration.written < 250, `migration: ${JSON.stringify(migration)}`)
  const old = await call('status')
  assert.equal(old.files, 10_000)
  assert.equal(old.large, 300_000)
  assert.equal(old.bytes, 419_988)
  assert.deepEqual(old.tiers, [
    { kind: 'cloud', node: '', storage: '', bytes: 119_988 },
    { kind: 'volume', node: 'device', storage: 'disk', bytes: 300_000 },
  ])
  assert.equal((await call('recent', [], 41)).length, 40)
  assert.deepEqual(await call('list', ['bulk/1'], 6), [{ name: 'f.txt', kind: 'file' }])
  assert.deepEqual(await call('list', [''], 5, 'root'), [{ name: 'bulk', kind: 'folder' }])
  assert.deepEqual(await call('check', [['bulk/1/f.txt', 'missing', 'bulk/1/f.txt']], 10), ['bulk/1/f.txt', 'bulk/1/f.txt'])
  assert.equal(await call('preview', ['missing'], 2), null)
  const first = await call('checkoutDelta', ['a'], 10_005, 'cold')
  assert.equal(first.length, 10_000)
  assert.ok(first.token && !('removed' in first))
  await assert.rejects(call('checkout', ['other']), /busy/)
  await assert.rejects(call('commit', ['a', first.version + 1, [], []]), /lease/)
  assert.equal(await call('commit', ['a', first.version, [], []], 6, 'noop'), 1)
  assert.equal(await call('commit', ['a', 0, [], []], 2, 'retry'), 1)
  await assert.rejects(call('checkoutDelta', ['a', first.token]), /already committed/)
  const empty = await call('checkoutDelta', ['b', first.token], 4, 'unchanged')
  assert.deepEqual([empty.files, empty.removed], [[], []])
  const note = await file('notes/a.txt', 'content')
  await call('stage', ['b', note.path, 0, 'content'])
  assert.equal(await call('commit', ['b', 1, [note], ['bulk/2/f.txt']], 50, 'replace', 40), 2)
  const next = await call('checkoutDelta', ['c', empty.token], 4, 'changed')
  assert.deepEqual(next.files, [note])
  assert.deepEqual(next.removed, ['bulk/2/f.txt'])
  await call('abort', ['c'])
  assert.equal(await call('preview', [note.path], 16, 'previewFile'), 'content')
  assert.equal(await call('grep', ['ont', 'notes'], 16), 'notes/a.txt:1:content')
  assert.equal(await call('grep', ['ont', note.path], 16, 'grepFile'), 'notes/a.txt:1:content')
  assert.deepEqual(await call('files', ['NOTES'], 1), [note.path])
  await call('write', ['copy', 'content', 'session'])
  await call('write', ['.hidden', '', 'session'], 48)
  await call('write', ['tmp', '', 'session'], 32, 'reuse')
  await call('remove', ['tmp', (await file('tmp')).hash])
  await call('write', ['copy', 'content', 'session', note.hash, true], 24, 'mode')
  await assert.rejects(call('write', [note.path, 'wrong', '', '']), /File changed/)
  await assert.rejects(call('write', ['.git/config', '', '']), /Invalid/)
  await assert.rejects(call('write', ['notes', '', '']), /cannot contain/)
  await assert.rejects(call('write', ['copy/child', '', '']), /cannot contain/)
  assert.deepEqual(await call('check', [['.hidden', 'copy', 'Copy', '../copy']]), ['copy'])
  assert.equal(await call('preview', ['.hidden']), null)
  assert.deepEqual(await call('files', ['hidden', true]), [])
  await call('relocate', [note.path, note.hash, { kind: 's3' }], 50)
  const moved = await call('status')
  assert.equal(moved.files, 10_002)
  assert.equal(moved.bytes, old.bytes + 2)
  assert.equal(moved.tiers.find((row) => row.kind === 's3').bytes, 14)
  const tree = await call('manifest', [], 8)
  assert.equal(tree.files.filter((row) => row.location.kind === 's3').length, 2)
  const legacy = await call('checkout', ['legacy'], 4)
  assert.equal(legacy.length, 10_002)
  assert.ok(!('token' in legacy))
  assert.deepEqual(await call('readBatch', ['legacy', [note.path, '.hidden']]), [null, ''])
  assert.equal(await call('readChunk', ['legacy', note.path, 0]), 'content')
  await call('abort', ['legacy'])
  const edit = await call('checkoutDelta', ['edit', next.token], 4)
  assert.deepEqual(edit.removed, [])
  assert.deepEqual(edit.files, [{ ...note, path: 'copy', executable: true }, await file('.hidden')])
  const conflict = [await file('new/child'), await file('new')]
  await assert.rejects(call('commit', ['edit', edit.version, conflict, ['copy']]), /cannot contain/)
  await assert.rejects(call('commit', ['edit', edit.version, [await file('../escape')], []]), /Unsafe/)
  await assert.rejects(call('commit', ['edit', edit.version, [note], []]), /Incomplete/)
  assert.deepEqual((await call('status')).tiers, moved.tiers)
  assert.deepEqual(await call('check', [['copy', 'new/child']]), ['copy'])
  await call('commit', ['edit', edit.version, [await file('copy/child')], ['copy']], 48, 'fileToDir')
  const last = await call('checkoutDelta', ['last', edit.token], 4)
  assert.deepEqual(last.removed, ['copy'])
  assert.deepEqual(last.files, [await file('copy/child')])
  await call('commit', ['last', last.version, [await file('copy')], ['copy/child']], 48, 'dirToFile')
  await call('remove', [note.path, note.hash])
  const final = await call('status')
  assert.equal(
    final.tiers.some((tier) => tier.kind === 's3'),
    false,
  )
  assert.equal(final.bytes, old.bytes - 12)
  await mf.setOptions(options(true))
  const restart = await call('cost')
  assert.ok(restart.read < 200, `restart: ${JSON.stringify(restart)}`)
  const restored = await call('status', [], 32, 'restored')
  assert.deepEqual(restored.tiers, final.tiers)
  assert.equal(restored.version, final.version)
  const cold = await call('checkoutDelta', ['cold', last.token], 5, 'restart')
  assert.notEqual(cold.token, last.token)
  assert.deepEqual(cold.files, [await file('copy')])
  assert.deepEqual(cold.removed, ['copy/child', note.path])
  await call('abort', ['cold'])
  const stale = await call('checkoutDelta', ['stale', last.token], 10_010, 'stale')
  assert.ok(!('removed' in stale))
  assert.deepEqual(stale.files, [await file('.hidden'), await file('copy')])
  await call('abort', ['stale'])
  await call('legacyWrite')
  await mf.setOptions(options())
  const rolled = await call('cost')
  assert.ok(rolled.written < 20)
  assert.equal((await call('status')).large, 0)
  const rolledBack = await call('checkoutDelta', ['rollback', stale.token], 10_010, 'rollback')
  assert.ok(!('removed' in rolledBack))
  assert.equal(rolledBack.length, 10_000)
  const removed = Array.from({ length: 300 }, (_, i) => `bulk/${i + 3}/f.txt`)
  await call('commit', ['rollback', rolledBack.version, [], removed], 3000, 'largeDelete', 1600)
  const reset = await call('checkoutDelta', ['reset', rolledBack.token], 5, 'reset')
  assert.ok(!('removed' in reset))
  assert.equal(reset.length, 9700)
  await call('abort', ['reset'])
  await call('legacyFiles', [], 10_000, 'legacyFiles', 5000)
  await mf.setOptions(options(true))
  await call('cost')
  const skills = await call('piFiles', [true, true], 1000)
  assert.equal(skills.length, 100)
  assert.equal(skills.files.find(f => f.path === '.pi/agent/skills/99/SKILL.md').text, 'old skill 99')
  assert.equal((await call('piMount', [], 1000)).length, 100)
  assert.equal((await call('grep', ['old skill', '.pi'], 900, 'legacyGrep')).split('\n').length, 100)
  t.diagnostic(JSON.stringify({ migration, restart, rowsRead: costs }))
})

await test('Workspace: bounded sync writes, staged retry and atomic recovery on both node protocols', async (t) => {
  const mf = new Miniflare(options())
  t.after(() => mf.dispose())
  for (const scope of ['legacy-node', 'batched']) {
    const costs = {}
    async function call(method, ...args) {
      const res = await mf.dispatchFetch('https://workspace.example/', { method: 'POST', body: JSON.stringify({ scope, method, args }) })
      const { value, error, cost } = await res.json()
      if (error) {throw new Error(error)}
      costs[method] = cost
      return value
    }
    const entries = await Promise.all(Array.from({ length: 100 }, (_, i) => file(`dir/${i}.txt`, `add file test ${i}`)))
    const paths = entries.map(f => f.path)
    const data = paths.map((path, i) => ({ path, data: btoa(`add file test ${i}`) }))
    const { version } = await call('checkout', 'job')
    if (scope === 'batched') {
      await assert.rejects(call('stageBatch', 'job', 1, [...data, ...data]), /Invalid/)
      await assert.rejects(call('stageBatch', 'job', 1, [{ path: '../escape', data: '' }]), /Invalid/)
      await assert.rejects(call('stageBatch', 'job', 1, [{ path: 'big', data: btoa('a'.repeat(512 * 1024 + 1)) }]), /too large/)
      await call('stageBatch', 'job', 1, data)
      await call('stageBatch', 'job', 1, data)
      await mf.setOptions(options(true))
      await call('cost')
      const corrupt = [...entries.slice(0, -1), { ...entries.at(-1), hash: entries[0].hash }]
      await assert.rejects(call('commit', 'job', version, corrupt, []), /digest mismatch/)
      assert.equal((await call('status')).files, 0)
    } else {
      await call('legacyStages', 'job', data)
    }
    const v = await call('commit', 'job', version, entries, [])
    const written = (costs.stageBatch ?? costs.legacyStages).written + costs.commit.written
    assert.ok(written < (scope === 'batched' ? 550 : 850), JSON.stringify(costs))
    assert.equal(await call('commit', 'job', version, entries, []), v)
    await mf.setOptions(options(scope === 'legacy-node'))
    await call('checkout', 'read')
    assert.deepEqual(await call('readBatch', 'read', paths), paths.map((_, i) => `add file test ${i}`))
    assert.ok(costs.readBatch.read < 250)
    await call('stageBatch', 'read', 2, data)
    await call('abort', 'read')
    await call('checkout', 'delete')
    await assert.rejects(call('commit', 'delete', v, entries, []), /Incomplete/)
    await call('commit', 'delete', v, [], paths)
    await call('sweep')
    assert.ok(costs.sweep.written < 125, JSON.stringify(costs.sweep))
    t.diagnostic(JSON.stringify({ scope, written, read: costs.readBatch.read, cleanup: costs.sweep.written }))
  }
})
