import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFile } from 'node:child_process'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { startDevice } from './device.mjs'

async function until(predicate) {
  for (let attempt = 0; attempt < 150; attempt++) {
    if (await predicate()) {
      return
    }
    await delay(100)
  }
  assert.fail(`Timed out: ${predicate}`)
}

const origin = 'https://computer.example'
const email = 'owner@example.test'
const password = crypto.randomUUID()
const bucket = new Map()
const notices = []
let damage = false
const options = {
  async outboundService(request) {
    const url = new URL(request.url)
    if (url.href === 'https://push.example/private') {
      notices.push(await request.text())
      return new Response(null, { status: 204 })
    }
    if (
      url.origin !== 'https://storage.example' ||
      !url.pathname.startsWith('/files/bangent/') ||
      !request.headers.get('authorization')?.startsWith('AWS4-HMAC-SHA256 ')
    ) {
      return new Response(null, { status: 403 })
    }
    if (request.method === 'PUT') {
      bucket.set(url.pathname, new Uint8Array(await request.arrayBuffer()))
      return new Response(null)
    }
    if (request.method === 'DELETE') {
      bucket.delete(url.pathname)
      return new Response(null, { status: 204 })
    }
    const data = bucket.get(url.pathname)
    if (!data) {
      return new Response(null, { status: 404 })
    }
    return new Response(damage ? new Uint8Array(data.length) : data, { headers: { 'content-length': String(data.length) } })
  },
  host: '127.0.0.1',
  modules: true,
  scriptPath: '.wrangler/bundle/worker.js',
  compatibilityDate: '2026-12-01',
  compatibilityFlags: ['nodejs_compat', 'fetch_redirect_error'],
  bindings: {
    BANGENT_PROVIDER: 'fake',
    BANGENT_OWNER_EMAIL: email,
    BANGENT_OWNER_PASSWORD: password,
    BANGENT_NTFY_URL: 'https://push.example/private',
    BANGENT_S3_URL: 'https://storage.example/files',
    BANGENT_S3_KEY: 'integration',
    BANGENT_S3_SECRET: crypto.randomUUID(),
    BANGENT_S3_REGION: 'us-east-1',
  },
  durableObjects: {
    COMPUTER: { className: 'ComputerDO', useSQLite: true },
    WORKSPACES: { className: 'WorkspaceDO', useSQLite: true },
    RUNTIMES: { className: 'RuntimeDO', useSQLite: true },
    RELAY: { className: 'RelayDO', useSQLite: true },
  },
  r2Buckets: ['OBJECTS'],
}

await test('self-hosted Worker: sign in, chat without a node, files, restore and device pairing', async (t) => {
  const mf = new Miniflare(convertV4MiniflareOptions(options))
  t.after(() => mf.dispose())
  const headers = { origin }
  function send(path, method = 'GET', body, extra = {}) {
    return mf.dispatchFetch(origin + path, {
      redirect: 'manual',
      method,
      headers: { ...headers, ...extra },
      body: ArrayBuffer.isView(body) ? body : JSON.stringify(body),
    })
  }
  async function json(...args) {
    const response = await send(...args)
    if (!response.ok) {
      assert.fail(`${args[0]} ${response.status} ${(await response.text()).slice(0, 500)}`)
    }
    return response.json()
  }
  assert.equal((await send('/')).status, 302)
  assert.match(await (await send('/login')).text(), /<!DOCTYPE html>/i)
  assert.equal((await send('/api/computer')).status, 401)
  assert.equal((await send('/api/nodes')).status, 401)
  const login = await send('/api/auth/login', 'POST', { email, password })
  assert.equal(login.status, 200)
  headers.cookie = login.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ')
  assert.equal((await send('/api/projects', 'POST', { name: 'Hello' })).status, 409)
  headers['x-bangent-login-generation'] = login.headers.get('x-bangent-login-generation')
  headers['x-csrf-token'] = headers.cookie.match(/bangent_csrf=([^;]+)/)[1]
  assert.equal((await send('/api/projects', 'POST', { name: 'Hello' }, { origin: 'https://elsewhere.example' })).status, 403)
  assert.match(await (await send('/')).text(), /<!DOCTYPE html>/i)
  assert.equal((await json('/api/settings')).status, 'ready')
  const { project } = await json('/api/projects', 'POST', { name: 'Hello' })
  const root = `/api/projects/${project.id}`
  const { session } = await json('/api/sessions', 'POST', { project: project.id })
  const chat = `/api/sessions/${session.id}`
  assert.equal((await json(chat)).session.project, project.id)
  await json(`${chat}/prompt`, 'POST', { text: 'hello', requestId: 'first' })
  for (let i = 0; i < 100; i++) {
    const snapshot = await json(chat)
    if (!snapshot.view.running && snapshot.view.messages.length >= 2) {
      break
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 40)
    })
  }
  assert.equal((await json(chat)).view.messages.at(-1).content[0].text, 'Fake: hello')
  assert.equal((await json('/api/sessions')).sessions[0].hasMessages, true)
  const defaults = `${chat}/project-defaults?project=${project.id}`
  await json(defaults, 'PATCH', { confirmed: true, action: 'add', expectedIds: [], text: 'Use TypeScript' })
  assert.equal((await json(defaults)).defaults[0].text, 'Use TypeScript')
  assert.equal((await json(`${root}/default-count`)).count, 1)
  await until(async () => (await json(`${root}/memory`)).status === 'available')
  const other = await json('/api/sessions', 'POST', { project: project.id })
  const next = `/api/sessions/${other.session.id}`
  const page = {
    'x-bangent-memory-page': crypto.randomUUID(),
    'x-bangent-memory-project': project.id,
    accept: 'text/event-stream',
  }
  const live = await send(`${next}/prompt`, 'POST', { text: 'Continue', requestId: 'more' }, page)
  assert.match(live.headers.get('content-type'), /text\/event-stream/)
  assert.equal(live.headers.has('x-bangent-first-context'), false)
  const reader = live.body.getReader()
  let frames = ''
  while (!frames.includes('"status"')) {
    const { value, done } = await reader.read()
    assert.ok(!done)
    frames += new TextDecoder().decode(value)
  }
  assert.match(frames, /Fake: hello/)
  const check = crypto.randomUUID()
  assert.equal((await send(`${next}/memory-check`, 'POST', { check }, page)).status, 204)
  assert.equal(
    (await send(`${next}/memory-check`, 'POST', { confirm: check }, { ...page, 'x-bangent-memory-page': 'other' })).status,
    409,
  )
  assert.equal((await send(`${next}/memory-check`, 'POST', { confirm: check }, page)).status, 204)
  await reader.cancel()
  await until(async () => !(await json(next)).view.running)
  const review = await json(`${root}/memory`)
  assert.equal((await send(`/api/shared/sessions/${session.id}`)).status, 404)
  await json(chat, 'PATCH', { shared: true })
  assert.equal(
    (await send(`${root}/memory`, 'PATCH', { action: 'clear', confirmed: true, revision: review.revision })).status,
    409,
  )
  assert.equal((await json(`/api/shared/sessions/${session.id}`)).messages.length, 2)
  await json(chat, 'PATCH', { shared: false })
  const path = 'notes/intro.md'
  const file = `${root}/file?path=${path}`
  const text = new TextEncoder().encode('你好 world')
  await json(`${file}&hash=`, 'PUT', text)
  assert.equal((await send(`${file}&hash=`, 'PUT', text)).status, 409)
  assert.equal(await (await send(`${chat}/preview?path=${path}`)).text(), '你好 world')
  assert.deepEqual((await json(`${chat}/files?dir=`)).entries, [{ name: 'notes', kind: 'folder' }])
  const large = new Uint8Array(300_000).fill(42)
  await json(`${root}/file?path=test.bin&hash=`, 'PUT', large)
  assert.deepEqual(new Uint8Array(await (await send(`${root}/file?path=test.bin`)).arrayBuffer()), large)
  assert.equal((await json('/api/computer')).projects.find((p) => p.id === project.id).version, 2)
  const { upload } = await json(`${chat}/attachments/uploads`, 'POST', {
    filename: 'hello.txt',
    size: text.length,
    mediaType: 'text/plain',
  })
  const url = `${chat}/attachments/uploads/${upload.id}`
  await json(url, 'PATCH', text.slice(0, 4), { 'upload-offset': '0' })
  assert.equal((await json(url)).upload.offset, 4)
  const { attachment } = await json(url, 'PATCH', text.slice(4), { 'upload-offset': '4' })
  assert.equal(await (await send(attachment.url)).text(), '你好 world')
  assert.deepEqual((await json('/api/nodes')).nodes, [])
  const pair = await json('/api/nodes/pair', 'POST')
  assert.ok(pair.code && pair.expiresAt > Date.now())
  await json(chat, 'DELETE')
  assert.equal((await send(chat)).status, 404)
  await json(`${chat}/restore`, 'POST')
  assert.equal((await json(chat)).view.messages.length, 2)
  const tmp = await mkdtemp(join(tmpdir(), 'bangent-cloud-'))
  t.after(() => rm(tmp, { recursive: true, force: true }))
  const endpoint = (await mf.ready).origin
  async function connect(name, code) {
    const child = await startDevice(join(tmp, name), endpoint, name, code)
    t.after(() => {
      child.kill()
    })
    const get = async () => (await json('/api/nodes')).nodes.find((n) => n.name === name)
    await until(async () => (await get())?.online)
    const device = await get()
    assert.equal(device.environment, true)
    return device.id
  }
  const piPath = '/api/settings/pi-resources'
  const global = await json(piPath)
  const home = `/api/projects/${global.home}`
  const reserved = (await json('/api/projects')).projects.filter(p => p.isHome)
  assert.deepEqual(reserved, [{ id: global.home, name: 'Home', path: '/projects/Home', isHome: true }])
  assert.equal((await send(home, 'DELETE')).status, 400)
  for (const value of [project.id, null]) {
    assert.equal((await send(piPath, 'PUT', { revision: global.revision, home: value })).status, 400)
  }
  assert.equal((await json(piPath)).home, global.home)
  const seed = (root, path, text) => json(`${root}/file?path=${path}&hash=`, 'PUT', new TextEncoder().encode(text))
  const skill = '.pi/agent/skills/style/SKILL.md'
  await seed(home, skill, '---\nname: style\ndescription: Global style\n---\nGlobal skill text')
  await seed(home, '.pi/agent/prompts/review.md', 'Review $1 / ${@:2} / ${3:-last}')
  await seed(home, '.pi/agent/settings.json', '{"theme":"dark"}')
  await seed(home, '.pi/agent/extensions/unknown.ts', 'throw new Error("not executable")')
  await seed(home, '.pi/agent/auth.json', 'not for the device')
  const alternative = '.agents/skills/copyedit/SKILL.md'
  await seed(home, alternative, '---\nname: copyedit\ndescription: Review drafts\n---\nReview drafts')
  const folders = (await json(`${home}/files?dir=`)).entries.filter(row => row.kind === 'folder').map(row => row.name)
  assert.deepEqual(folders.sort(), ['.agents', '.pi'])
  const resources = new Set((await json(`${home}/files?dir=.pi/agent`)).entries.map(row => row.name))
  assert.ok(resources.has('skills') && !resources.has('auth.json'))
  assert.deepEqual((await json(`${home}/files?q=SKILL.md`)).files.sort(), [alternative, skill])
  assert.match(await (await send(`${home}/preview?path=${alternative}`)).text(), /Review drafts/)
  assert.match(await (await send(`${home}/preview?path=${skill}`)).text(), /Global skill text/)
  assert.deepEqual((await json(`${home}/files?q=auth.json`)).files, [])
  assert.equal((await send(`${home}/preview?path=.pi/agent/auth.json`)).status, 404)
  const objects = await mf.getR2Bucket('OBJECTS')
  const workspaces = await mf.getDurableObjectNamespace('WORKSPACES')
  const objectKey = (id, hash) => `workspaces/${workspaces.idFromName(id)}/${hash}`
  const homeTree = await json(`${home}/manifest`)
  for (const { hash, path } of homeTree.files) {
    const object = await objects.get(objectKey(global.home, hash))
    assert.ok(object, `Home file ${path} missing from R2`)
    assert.equal(await object.text(), await (await send(`${home}/file?path=${path}`)).text())
  }
  for (const { hash, size } of (await json(`${root}/manifest`)).files) {
    assert.equal(!!(await objects.head(objectKey(project.id, hash))), size > 256 * 1024, 'ordinary project storage threshold')
  }
  const promptFile = homeTree.files.find((f) => f.path.endsWith('review.md'))
  const move = { path: promptFile.path, hash: promptFile.hash }
  const promptKey = objectKey(global.home, move.hash)
  await json(`${home}/storage`, 'POST', { ...move, kind: 's3' })
  assert.equal(await objects.head(promptKey), null)
  await json(`${home}/storage`, 'POST', { ...move, kind: 'cloud' })
  assert.ok(await objects.head(promptKey), 'returning to cloud restores the R2 blob')
  const prefs = await json(piPath)
  assert.deepEqual(prefs.detected, ['.pi/agent/extensions/unknown.ts'])
  const update = { adapter: 'billion-context', hash: prefs.hash, enabled: true, revision: prefs.revision }
  assert.equal((await send(piPath, 'PUT', { ...update, adapter: 'other' })).status, 400)
  const active = await json(piPath, 'PUT', update)
  assert.equal(active.switches['billion-context'], true)
  const configObject = await objects.get(objectKey(global.home, active.hash))
  assert.equal((await configObject.json()).bangentExtensions['billion-context'], true)
  assert.equal((await send(piPath, 'PUT', update)).status, 409)
  assert.equal((await (await send(`${home}/file?path=.pi/agent/settings.json`)).json()).theme, 'dark')
  const projectId = (await json('/api/projects', 'POST', { name: 'Scoped' })).project.id
  const scoped = `/api/sessions/${(await json('/api/sessions', 'POST', { project: projectId })).session.id}`
  const localSkill = '.agents/skills/style/SKILL.md'
  await seed(`/api/projects/${projectId}`, localSkill, '---\nname: style\ndescription: Project style\n---\nLocal skill text')
  await seed(`/api/projects/${projectId}`, '.pi/extensions/pi-web-access/index.ts', 'throw new Error("not executed")')
  assert.deepEqual((await json(`${scoped}/files/check`, 'POST', { paths: [localSkill, '.env'] })).files, [localSkill])
  assert.match(await (await send(`${scoped}/preview?path=${localSkill}`)).text(), /Local skill text/)
  const style = async () => (await json(`${scoped}/choices`)).commands.filter(item => item.name === 'skill:style').map(item => item.description)
  assert.deepEqual(await style(), ['Global style'])
  const trust = await json(piPath, 'PUT', { project: projectId, trusted: true, revision: active.revision })
  assert.deepEqual(await style(), ['Project style'])
  assert.equal(trust.inherited['billion-context'], true)
  assert.equal(trust.switches['pi-web-access'], true)
  const local = await json(piPath, 'PUT', { ...update, project: projectId, enabled: false, hash: trust.hash, revision: trust.revision })
  assert.equal(local.switches['billion-context'], false)
  assert.equal((await json(piPath)).switches['billion-context'], true)
  async function prompt(text) {
    await json(`${scoped}/prompt`, 'POST', { text })
    await until(async () => !(await json(scoped)).view.running)
    const { messages } = (await json(scoped)).view
    return messages.at(-1).content[0].text
  }
  const platform = async (action, args = {}) => {
    const reply = await prompt(`tool:bangent ${JSON.stringify({ action, ...args })}`)
    assert.match(reply, /^Fake: \{/)
    return JSON.parse(reply.slice(6))
  }
  const inspected = await platform('platform.inspect')
  assert.equal(inspected.projectId, projectId)
  assert.equal(`/api/sessions/${inspected.sessionId}`, scoped)
  const child = await platform('session.start', { prompt: 'Hello from parent', model: { provider: 'fake', id: 'fake' } })
  const sessionId = child.session.id
  assert.equal(child.link, `/s/${sessionId}`)
  assert.equal(child.session.project, projectId)
  const childView = async () => (await json(`/api/sessions/${sessionId}`)).view
  await until(async () => !(await childView()).running)
  assert.equal((await platform('session.read', { sessionId })).reply, 'Fake: Hello from parent')
  await platform('session.send', { sessionId, text: 'Continue here' })
  await until(async () => !(await childView()).running)
  assert.equal((await childView()).messages.at(-1).content[0].text, 'Fake: Continue here')
  assert.equal((await platform('session.read')).session.id, inspected.sessionId)
  assert.equal(await prompt('/review "a b" c'), 'Fake: Review a b / c / last')
  assert.match(await prompt('/skill:style test'), /Local skill text/)
  assert.ok(!(await prompt('tool:acp_status {}')).includes('"turns"'))
  const inherited = await json(piPath, 'PUT', { ...update, project: projectId, enabled: null, hash: local.hash, revision: local.revision })
  assert.match(await prompt('tool:acp_status {}'), /"turns"/)
  assert.match(await prompt('tool:read {"path":"~/.pi/agent/skills/style/SKILL.md"}'), /Global skill text/)
  assert.ok(!(await prompt('tool:read {"path":"~/.pi/agent/auth.json"}')).includes('not for the device'))
  await json(piPath, 'PUT', { mount: true, revision: inherited.revision })
  const envPath = '/api/settings/environment'
  const variable = { name: 'GH_TOKEN', value: crypto.randomUUID() }
  const configured = await json(envPath, 'PUT', variable)
  const [handle] = configured.environment
  assert.deepEqual(Object.keys(handle).sort(), ['name', 'revision'])
  assert.ok(!JSON.stringify(configured).includes(variable.value))
  async function run(requestId, expected) {
    const command = 'set -e; test -f "$BANGENT_HOME/.pi/agent/skills/style/SKILL.md"; test ! -e "$BANGENT_HOME/.pi/agent/auth.json"; test ! -e "$BANGENT_HOME/.pi/agent/settings.json"; test "${#GH_TOKEN}" = 36; printf "%s\\n" "$GH_TOKEN"; cat notes/intro.md >> result.txt; echo done'
    const count = (await json(chat)).view.messages.length
    const response = await send(`${chat}/bash`, 'POST', { requestId, command })
    assert.equal(response.status, 202)
    await until(async () => {
      const { view } = await json(chat)
      return !view.running && view.messages.length > count && view.messages.at(-1).role === 'bashExecution'
    })
    const jobs = (await json('/api/nodes')).jobs
    assert.equal(jobs[0].state, 'succeeded')
    const snapshot = await json(chat)
    assert.ok(!JSON.stringify({ snapshot, jobs }).includes(variable.value), 'command variable leaked to the chat or job list')
    assert.match(snapshot.view.messages.at(-1).output, /\[REDACTED\]\ndone/)
    assert.equal(await (await send(`${root}/file?path=result.txt`)).text(), expected)
    await until(async () => !!(await json('/api/sessions')).sessions.find((row) => row.id === session.id)?.result)
    const latest = (await json('/api/sessions')).sessions.find((row) => row.id === session.id).result
    assert.equal((await send(`${chat}/result/ack`, 'POST', { resultId: latest.id })).status, 204)
  }
  const { hash } = (await json(`${root}/manifest`)).files.find((f) => f.path === path)
  const target = { kind: 's3', path, hash }
  damage = true
  assert.equal((await send(`${root}/storage`, 'POST', target)).status, 409)
  assert.equal(await (await send(file)).text(), '你好 world')
  damage = false
  await json(`${root}/storage`, 'POST', target)
  assert.equal(bucket.size, 1)
  assert.equal(await (await send(file)).text(), '你好 world')
  await json(`${file}&hash=${hash}`, 'DELETE')
  await json(`${file}&hash=`, 'PUT', text)
  damage = true
  assert.equal(await (await send(file)).text(), '你好 world')
  damage = false
  const first = await connect('first', pair.code)
  const txt = new TextDecoder().decode(text)
  await run('node-job-1', txt)
  await json(`${root}/storage`, 'POST', { kind: 'volume', nodeId: first, storage: 'disk', path, hash })
  assert.equal(await (await send(file)).text(), txt)
  assert.equal((await send(`/api/nodes/${first}`, 'DELETE')).status, 409)
  await json(`${root}/storage`, 'POST', { kind: 'cloud', path, hash })
  await json(`/api/nodes/${first}`, 'DELETE')
  assert.equal(await (await send(file)).text(), txt)
  await connect('second', (await json('/api/nodes/pair', 'POST')).code)
  await run('node-job-2', txt + txt)
  const otherProject = (await json('/api/projects', 'POST', { name: 'Another' })).project
  const separate = `/api/sessions/${(await json('/api/sessions', 'POST', { project: otherProject.id })).session.id}`
  async function verifyEnvironment(length) {
    const command = `test "\${#GH_TOKEN}" = ${length} && echo verified-${length}`
    assert.equal((await send(`${separate}/bash`, 'POST', { requestId: crypto.randomUUID(), command })).status, 202)
    await until(async () => (await json(separate)).view.messages.at(-1)?.output?.includes(`verified-${length}`))
  }
  await verifyEnvironment(36)
  const rotated = await json(envPath, 'PUT', { ...handle, value: crypto.randomUUID().slice(0, 21) })
  assert.equal((await send(envPath, 'DELETE', handle)).status, 409)
  await verifyEnvironment(21)
  await json(envPath, 'DELETE', rotated.environment[0])
  await verifyEnvironment(0)
  const archive = join(tmp, 'archive')
  const cli = async (url, ...args) =>
    promisify(execFile)('bun', ['scripts/cloud-archive.ts', ...args], {
      env: { ...process.env, BANGENT_URL: url, BANGENT_OWNER_EMAIL: email, BANGENT_OWNER_PASSWORD: password },
    })
  assert.ok((await cli(endpoint, 'list')).stdout.includes(`${project.id}\tHello`))
  await cli(endpoint, 'backup', archive, project.id)
  await cli(endpoint, 'verify', archive)
  const restored = new Miniflare(convertV4MiniflareOptions(options))
  t.after(() => restored.dispose())
  await cli((await restored.ready).origin, 'restore', archive, 'Restored')
  const login2 = await restored.dispatchFetch(origin + '/api/auth/login', {
    method: 'POST',
    headers: { origin },
    body: JSON.stringify({ email, password }),
  })
  const cookie = login2.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ')
  const get = (path) =>
    restored.dispatchFetch(origin + path, {
      headers: { cookie, 'x-bangent-login-generation': login2.headers.get('x-bangent-login-generation') },
    })
  const snapshot = await (await get(chat)).json()
  assert.equal(snapshot.view.messages.length, 4)
  assert.equal(await (await get(`${chat}/preview?path=result.txt`)).text(), txt + txt)
  assert.equal(await (await get(attachment.url)).text(), txt)
  await assert.rejects(cli((await restored.ready).origin, 'restore', archive, 'Conflict'), /HTTP 409/)
  await writeFile(join(archive, hash), 'not the backed-up file')
  await assert.rejects(cli(endpoint, 'verify', archive), /Corrupt archive file/)
  await promisify(execFile)('bun', ['deploy/cloudflare/legacy.mjs', tmp])
  const legacy = join(tmp, 'legacy')
  await promisify(execFile)('bun', ['scripts/cloud-archive.ts', 'legacy', legacy, '/workspace/Legacy'], {
    env: {
      ...process.env,
      BANGENT_OLD_ROOT: '/workspace',
      BANGENT_WORKSPACE_ROOT: join(tmp, 'projects'),
      BANGENT_DATA: join(tmp, 'data'),
    },
  })
  const manifest = JSON.parse(await readFile(join(legacy, 'manifest.json'), 'utf8'))
  assert.deepEqual(
    manifest.files.map((f) => f.path),
    ['notes/hello.md'],
  )
  await cli((await restored.ready).origin, 'restore', legacy)
  const previous = await (await get('/api/sessions/old-chat')).json()
  assert.equal(previous.view.messages.at(-1).content[0].text, 'Old reply')
  assert.equal(previous.draft, 'Next question')
  assert.equal((await get('/api/shared/sessions/old-chat')).status, 404)
  assert.equal(await (await get('/api/sessions/old-chat/attachments/old-file')).text(), 'note')
  assert.equal((await (await get(`/api/projects/${previous.session.project}/brief`)).json()).body, 'Owner reviewed brief')
  assert.equal((await (await get(`/api/projects/${previous.session.project}/default-count`)).json()).count, 1)
  if (process.env.BANGENT_TEST_ALARMS === '1') {
    const alarmAt = Date.now() + 130_000
    let latest
    do {
      await delay(2000)
      latest = await json(`${root}/memory`)
    } while (!latest.memory.summary && Date.now() < alarmAt)
    assert.match(latest.memory.summary, /Fake: Continue/)
    assert.deepEqual(notices, ['有新回复 · New reply'])
    const cleared = await json(`${root}/memory`, 'PATCH', {
      action: 'forget',
      source: `/s/${other.session.id}`,
      confirmed: true,
      revision: latest.revision,
    })
    assert.equal(cleared.status, 'empty')
  }
})

// Seed the legacy storage layout with ordinary writes, then enable Home on the same DO.
await test('Home R2: interrupted upgrade, device commit, deduplication and cleanup', async (t) => {
  const worker = await readFile('.wrangler/bundle/worker.js', 'utf8')
  const fixture = `
    import { WorkspaceDO } from './worker.js'
    export class Upgrade extends WorkspaceDO {
      constructor(ctx, env) {
        const unavailable = { put: async () => { throw new Error('R2 unavailable') } }
        super(ctx, env.OFFLINE ? { ...env, OBJECTS: unavailable } : env)
      }
      async collect() {
        this.ctx.storage.sql.exec('UPDATE unused SET since=0')
        await super.alarm()
        return this.ctx.storage.getAlarm()
      }
      async legacyWrite() {
        // Old Workers changed the manifest and FS without advancing the Home watermark.
        this.home = false
        await this.write('legacy', new TextEncoder().encode('during rollback'), '')
        return this.manifest()
      }
      async evict(hash) {
        this.ctx.storage.sql.exec('DELETE FROM local_blobs WHERE hash=?', hash)
        await this.legacy.fs.rm('/' + hash, { force: true })
      }
    }
    export default {
      async fetch(request, env) {
        const ws = env.WORKSPACES.getByName('existing')
        const op = new URL(request.url).pathname
        const path = '.pi/agent/AGENTS.md'
        const bytes = text => new TextEncoder().encode(text)
        if (op === '/seed') {
          for (let i = 0; i < 18; i++) {
            await ws.write(i ? 'example/' + i : path, bytes('before ' + i), '')
          }
          await ws.write('alias', bytes('before 0'), '')
          await ws.write('empty', bytes(''), '')
          await ws.write('external', bytes('keep on S3'), '')
          const file = (await ws.manifest()).files.find(f => f.path === 'external')
          await ws.relocate(file.path, file.hash, { kind: 's3' })
        }
        if (op === '/upgrade') await ws.enableHomeR2()
        if (op === '/collect') return Response.json(await ws.collect())
        if (op === '/rollback') return Response.json(await ws.legacyWrite())
        if (op === '/failed-write') {
          try { await ws.write(path, bytes('must not publish'), '') }
          catch (error) { return Response.json(error.message) }
          return Response.json(null)
        }
        if (op === '/commit') {
          const { version } = await ws.checkout('device-job')
          const data = bytes('after')
          const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data)).toHex()
          await ws.stage('device-job', path, 0, data)
          await ws.commit('device-job', version, [{ path, hash, size: data.length }], [])
          await ws.evict(hash)
        }
        if (op === '/remove') {
          const alias = (await ws.manifest()).files.find(f => f.path === 'alias')
          await ws.remove(alias.path, alias.hash)
        }
        return Response.json({ text: new TextDecoder().decode(await ws.read(path)), manifest: await ws.manifest() })
      }
    }`
  const config = (offline, restart = false) => convertV4MiniflareOptions({
    host: options.host,
    compatibilityDate: options.compatibilityDate,
    compatibilityFlags: options.compatibilityFlags,
    modules: [
      { type: 'ESModule', path: 'upgrade.js', contents: fixture },
      { type: 'ESModule', path: 'worker.js', contents: worker },
    ],
    durableObjects: { WORKSPACES: { className: 'Upgrade', useSQLite: true } },
    outboundService: (request) => options.outboundService(request),
    r2Buckets: ['OBJECTS'],
    bindings: { ...options.bindings, OFFLINE: offline, RESTART: restart },
  })
  const mf = new Miniflare(config(true))
  t.after(() => mf.dispose())
  const call = async (op) => (await mf.dispatchFetch(`https://upgrade.example/${op}`)).json()
  const before = await call('seed')
  assert.equal(before.text, 'before 0')
  assert.deepEqual(await call('upgrade'), before)
  assert.ok((await call('collect')) > Date.now() + 1000, 'a failed batch must schedule a retry')
  assert.equal((await (await mf.getR2Bucket('OBJECTS')).list()).objects.length, 0)
  assert.match(await call('failed-write'), /R2 unavailable/)
  assert.deepEqual(await call('read'), before, 'a failed write must not change the manifest or break reads')
  await mf.setOptions(config(false))
  assert.deepEqual(await call('read'), before)
  await call('collect')
  const r2 = await mf.getR2Bucket('OBJECTS')
  await until(async () => (await r2.list()).objects.length === 19)
  assert.deepEqual(await call('upgrade'), before)
  const ns = await mf.getDurableObjectNamespace('WORKSPACES')
  const key = (file) => `workspaces/${ns.idFromName('existing')}/${file.hash}`
  for (const file of before.manifest.files) {
    assert.equal(!!(await r2.head(key(file))), file.location.kind === 'cloud', file.path)
  }
  const after = await call('commit')
  assert.equal(after.text, 'after', 'can read from R2 without the local copy')
  assert.equal(after.manifest.version, before.manifest.version + 1)
  const alias = after.manifest.files.find((f) => f.path === 'alias')
  await call('collect')
  assert.equal(await (await r2.get(key(alias))).text(), 'before 0', 'the alias still references the old blob')
  await call('remove')
  await call('collect')
  assert.equal(await r2.head(key(alias)), null)
  const rolled = await call('rollback')
  const legacy = key(rolled.files.find((f) => f.path === 'legacy'))
  assert.equal(await r2.head(legacy), null)
  await mf.setOptions(config(false, true))
  assert.deepEqual((await call('read')).manifest, rolled)
  const recovered = await mf.getR2Bucket('OBJECTS')
  await until(async () => !!(await recovered.head(legacy)))
  assert.equal(await (await recovered.get(legacy)).text(), 'during rollback')
})
