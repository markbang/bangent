import { Response } from 'miniflare'
import { build } from 'esbuild'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { githubFixture } from './github.mjs'
import { providerChecks, providerFixture } from './providers.mjs'
import { tuningChecks, tuningFixture } from './tuning.mjs'

const bundle = await build({
  entryPoints: ['cloud/test/worker.ts'], bundle: true, platform: 'neutral', mainFields: ['module', 'main'],
  external: ['node:*', 'cloudflare:*'], format: 'esm', write: false, target: 'es2024',
})
const options = {
  modules: true, script: bundle.outputFiles[0].text, compatibilityDate: '2026-12-01', compatibilityFlags: ['nodejs_compat', 'fetch_redirect_error'],
  bindings: { BANGENT_PROVIDER: 'fake' }, durableObjects: {
    RUNTIMES: { className: 'RuntimeFixture', useSQLite: true }, COMPUTER: { className: 'ComputerDO', useSQLite: true },
    WORKSPACES: { className: 'ComputerDO', useSQLite: true }, RELAY: { className: 'ComputerDO', useSQLite: true },
  },
}
const mf = new Miniflare(convertV4MiniflareOptions(options))
const owner = { 'x-bangent-answer-reader': 'en', 'x-bangent-rich-views': '1' }
const send = (path, body, method = 'POST') => mf.dispatchFetch(`https://test.invalid${path}`, body === undefined ? { headers: owner } : {
  method, body: JSON.stringify(body), headers: { ...owner, 'Content-Type': 'application/json' },
})
function check(ok, message) {if (!ok) {throw new Error(message)}}
async function json(path, body) {
  const res = await send(path, body)
  if (!res.ok) {throw new Error(`${path} ${res.status}: ${(await res.text()).slice(0, 1024)}`)}
  return res.json()
}
async function until(fn, condition) {
  let value
  for (let i = 0; i < 200; i++) {
    value = await fn()
    if (condition(value)) {return value}
    await new Promise(resolve => {setTimeout(resolve, 50)})
  }
  throw new Error(`Timed out waiting for ${condition}: ${JSON.stringify(value).slice(-2400)}`)
}
const path = '/api/sessions/chat'
const snapshot = () => json(`${path}?compact=1&openui=2&collections=1`)
const settled = () => until(snapshot, page => !page.view.running && !page.view.bash)
const tool = (name, args) => json(`${path}/prompt`, { text: `tool:${name} ${JSON.stringify(args)}` })
const answer = page => page.view.messages.at(-1)?.content?.[0]?.text
async function run(name, args, text) {
  await tool(name, args)
  const page = await settled()
  check(answer(page)?.includes(text), `${name}: ${JSON.stringify(page.view.messages.slice(-4))}`)
  return page
}
async function restart() {
  const before = (await snapshot()).cursor.split(':')[0]
  await mf.setOptions(convertV4MiniflareOptions({ ...options, bindings: { ...options.bindings, NEW_ISOLATE: before } }))
  check((await snapshot()).cursor.split(':')[0] !== before, 'expected a new isolate')
}
async function nextAlarm(session, archive) {
  await json(`${session}/purge`, {})
  archive.saved.schedules[0].due = Date.now() - 1
  await json(`${session}/restore`, archive)
  await until(() => json(`${session}/backup`), data => data.saved.schedules[0].due > Date.now())
  return notices(await json(session))
}
const notices = page => page.view.messages.filter(message => message.role === 'custom').map(message => message.content)
async function watch(pr, action = 'ci_until_green') {
  const session = `/api/sessions/pr-${pr}`
  const args = { action, repo: 'demo/project', pr }
  await json(`${session}/prompt`, { text: `tool:follow_up ${JSON.stringify(args)}` })
  const page = await until(() => json(session), page => notices(page).length)
  const items = (await json(`${session}/follow-ups`)).items
  return { session, items, notice: notices(page)[0] }
}
try {
  check((await json('/catalog'))[0].id === 'fake', 'fake model catalog')
  check((await snapshot()).view.messages.length === 0, 'empty session')
  const first = await send(`${path}/prompt`, { text: 'hello', requestId: 'one' })
  check(first.headers.get('x-bangent-first-context') === 'test-context-chat' && (await first.json()).disposition === 'started', 'first memory handoff')
  const reply = await until(snapshot, page => !page.view.running)
  check(reply.view.messages.at(-1)?.content[0].text === 'Fake: hello', `unexpected answer ${JSON.stringify(reply.view.messages)}`)
  const res = await send(`${path}/events?cursor=${reply.cursor.split(':')[0]}:0`)
  const reader = res.body.getReader()
  let stream = ''
  while (!stream.includes('agent_settled')) {stream += new TextDecoder().decode((await reader.read()).value)}
  await reader.cancel()
  check(stream.includes('Fake: hello'), 'SSE replay')
  const rail = await until(() => json('/rail'), rail => rail.chat?.result)
  check(rail.chat.excerpt === 'Fake: hello' && Object.values(rail).some(item => item.provider === 'fake'), 'memory and usage')
  const replay = await send(`${path}/prompt`, { text: 'hello', requestId: 'one' })
  check(!replay.headers.has('x-bangent-first-context') && (await replay.json()).disposition === 'started', 'idempotent receipt')
  check((await snapshot()).view.messages.length === 2, 'no duplicate')
  check((await json(`${path}/search`, { query: 'hello' })).hits.length === 2, 'search')
  check((await send(`${path}/draft`, { draft: 'draft' }, 'PUT')).ok, 'draft')
  await restart()
  check((await snapshot()).draft === 'draft', 'durable draft')
  const second = await send(`${path}/prompt`, { text: 'read', attachments: ['chat'] })
  check(!second.headers.has('x-bangent-first-context') && second.ok, 'no repeat capture')
  check(answer(await settled()).includes('attachment content'), 'attached data')
  check((await json(`${path}/choices`)).commands.some(command => command.name === 'brief'), 'brief command')
  check((await json(`${path}/prompt`, { text: '/brief' })).disposition === 'handled', 'editor command')
  const brief = (await json(`${path}/workbench`)).dialog
  check(brief.prefill === 'project brief', 'editor prefill')
  await json(`${path}/ui/${brief.id}`, { value: 'updated' })
  check((await json('/rail'))['brief:chat'].body === 'updated', 'brief save')
  process.stdout.write('workerd: conversation, cursor, metadata and attachment OK\n')
  await run('write', { path: 'test.txt', content: 'Hi' }, 'Written.')
  await run('edit', { path: 'test.txt', edits: [{ oldText: 'Hi', newText: 'Checked' }] }, 'Edited.')
  await run('read', { path: 'test.txt' }, 'Checked')
  await restart()
  const folded = await mf.dispatchFetch(`https://test.invalid${path}?compact=1&openui=2`, {
    headers: { ...owner, accept: 'application/vnd.bangent.folded+json' },
  })
  const editTrace = (await folded.json()).view.messages.find(message => message.folded?.edits)?.folded
  const edits = editTrace?.edits.recent ?? []
  check(edits.length === 1 && edits[0].path === 'test.txt', 'folded edit review')
  const { epoch, traceEpoch, from, end } = editTrace
  const range = `${path}/history?compact=1&openui=2&after=${epoch}:${from}&traceEpoch=${traceEpoch}`
  const detail = await json(`${range}&end=${end}`)
  check(detail.messages.length === end - from && detail.after === null, 'expanding an earlier trace must stop before the next turn')
  check(detail.messages.some(message => message.role === 'toolResult' && message.toolCallId === edits[0].id), 'expanded edit result')
  check((await json(range)).messages.length > detail.messages.length, 'unbounded history includes the following turn')
  check((await send(`${range}&end=${from - 1}`)).status === 409, 'reject reversed history range')
  const reviewed = await json(`${path}/tool-result?call=${encodeURIComponent(edits[0].id)}`)
  check(reviewed.details?.patch.includes('--- test.txt') && reviewed.details.patch.includes('-Hi') && reviewed.details.patch.includes('+Checked'), 'original edit patch')
  await tool('ask', { question: 'Choice?', options: ['red', 'blue'] })
  const open = await until(snapshot, page => page.view.dialogs.length)
  const dialog = open.view.dialogs[0].id
  const steer = { text: 'new direction', requestId: 'steer' }
  const later = { text: 'after this', requestId: 'later', behavior: 'followUp' }
  for (const body of [steer, later, steer]) {
    check((await json(`${path}/prompt`, body)).disposition === 'queued', 'running prompt is accepted once')
  }
  await restart()
  const { steering, followUp } = (await snapshot()).view.queue
  check(steering.join() === steer.text && followUp.join() === later.text, 'both queues survive restart without duplicates')
  check((await json(`${path}/workbench`)).dialog.id === dialog, 'durable UI')
  await json(`${path}/ui/${dialog}`, { value: 'blue' })
  const resumed = await settled()
  const replies = resumed.view.messages.filter(m => m.role === 'assistant').map(m => m.content[0]?.text)
  check(replies.at(-2) === `Fake: ${steer.text}` && replies.at(-1) === `Fake: ${later.text}`, 'steer then follow-up: ' + JSON.stringify(replies.slice(-3)))
  check(!resumed.view.queue.steering.length && !resumed.view.queue.followUp.length, 'queues drained')
  check((await json(`${path}/prompt`, later)).disposition === 'queued' && !(await snapshot()).view.running, 'queued receipt replay')
  process.stdout.write('workerd: workspace and parked UI OK\n')
  await json(`${path}/bash`, { command: 'pwd', requestId: 'term' })
  const term = await settled()
  check(term.view.messages.at(-1)?.output === 'Ran pwd', 'terminal: ' + JSON.stringify(term.view.messages.at(-1)))
  await json(`${path}/bash`, { command: 'pwd', requestId: 'term' })
  check((await snapshot()).view.messages.length === term.view.messages.length, 'bash replay')
  await json(`${path}/bash`, { command: 'legacy-node', requestId: 'legacy' })
  const rejected = (await settled()).view.messages.at(-1)?.output
  check(rejected.includes('Home') && rejected.includes('bangent-node 0.5.0'), 'actionable terminal rejection')
  await run('bash', { command: 'legacy-node' }, rejected)
  await run('bash', { command: 'lost-ack' }, 'Ran lost-ack')
  check(Object.values(await json('/rail')).filter(job => job.command === 'lost-ack').length === 1, 'lost acknowledgement recovered by receipt')
  const unknown = await run('bash', { command: 'unconfirmed' }, 'Check job status before retrying')
  check(!JSON.stringify(unknown.view.messages).includes('private RPC details'), 'no raw dispatch exception in history')
  await tool('bash', { command: 'delayed' })
  await until(snapshot, page => Object.values(page.view.tools).some(tool => tool.partialResult))
  await restart()
  check(answer(await settled()).includes('Ran delayed'), 'resumed relay')
  // Deliver the one-shot signal while status still reports running: as with a deadline,
  // the same key cannot be used for the next sleep.
  await tool('bash', { command: 'long-running' })
  await until(snapshot, page => Object.values(page.view.tools).some(tool => tool.partialResult))
  const [jobId] = Object.entries(await json('/rail')).find(([, row]) => row.command === 'long-running')
  await json(`${path}/wake-job`, { jobId })
  await until(() => json('/rail'), rows => rows[jobId].state === 'succeeded')
  await json(`${path}/wake-job`, { jobId })
  check(answer(await settled()).includes('Ran long-running'), 'keep watching the original job after the one-shot signal closes')
  await tool('bash', { command: 'lost-wake' })
  await until(snapshot, page => Object.values(page.view.tools).some(tool => tool.partialResult))
  await json(`${path}/recover`, {})
  await json(`${path}/recover`, {})
  check(answer(await settled()).includes('Ran lost-wake'), 'watchdog recovered a missed node notification')
  check(Object.values(await json('/rail')).filter(row => row.command === 'lost-wake').length === 1, 'no second dispatch')
  await tool('bash', { command: 'hang' })
  await until(snapshot, page => Object.values(page.view.tools).some(tool => tool.partialResult))
  await json(`${path}/abort`, {})
  await settled()
  check(Object.values(await json('/rail')).some(job => job.state === 'stopped'), 'cancelled relay')
  process.stdout.write('workerd: terminal, relay recovery and stop OK\n')
  const program = 'root = Col([number])\n$n = 2\nnumber = Input($n, "Count", "number")'
  const view = await run('bangent_reply', { kind: 'view', text: 'Adjust', program, standalone: true }, 'Adjust')
  const current = view.view.currentAnswer
  check(current?.program === program, 'view: ' + JSON.stringify(view.view.messages.slice(-4)))
  check(!(await json(path)).view.currentAnswer, 'private view only')
  check(!(await json(`${path}/shared`)).messages.some(message => message.text === program), 'not shared')
  const edit = { requestId: 'update', text: '', behavior: 'answerEdit', answerEdit: { id: current.id, revision: current.revision, changes: [{ name: current.values[0].name, value: 4 }] } }
  await json(`${path}/prompt`, edit)
  check((await settled()).view.currentAnswer.values[0].value === 4, 'edit')
  check((await send(`${path}/prompt`, { ...edit, requestId: 'old' })).status === 409, 'stale edit')
  check((await json(`${path}/prompt`, edit)).disposition === 'started', 'edit replay')
  await run('follow_up', { action: 'ci_until_green', repo: 'demo/project', pr: 1, language: 'zh' }, '未配置 GitHub 访问权限，未启动跟踪。')
  check(!(await json(`${path}/follow-ups`)).items.length, 'no watch without GitHub access')
  await run('follow_up', { action: 'digest', daily: '00:00', timeZone: 'UTC' }, 'daily')
  const [item] = (await json(`${path}/follow-ups`)).items
  check((await json(`${path}/follow-ups`, { action: 'pause', id: item.id, version: item.version })).items[0].paused, 'pause digest')
  process.stdout.write('workerd: OpenUI and schedules OK\n')
  const copy = await json(`${path}/backup`)
  const target = '/api/sessions/copy'
  await json(`${target}/restore`, copy)
  check((await json(target)).view.messages.length === (await json(path)).view.messages.length, 'backup')
  await json(`${target}/purge`, {})
  check(!(await json(target)).view.messages.length, 'purge')
  await json(`${target}/restore`, { jsonl: '', draft: 'empty' })
  check((await json(target)).draft === 'empty', 'draft migration')
  await json('/api/sessions/old/restore', { jsonl: JSON.stringify({ type: 'message', id: 'old', parentId: null, message: { role: 'user', content: 'legacy', timestamp: 123 } }) })
  check((await json('/api/sessions/old')).view.messages[0].content === 'legacy', 'legacy import')
  const originalReplyId = '3dfa6b0d-4942-4215-925b-3209b956c751'
  const legacy = '/api/sessions/legacy'
  const jsonl = [
    { type: 'custom', id: 'a', parentId: null, customType: 'bangent_original_reply', data: { id: originalReplyId, text: 'withheld source' } },
    { type: 'message', id: 'b', parentId: 'a', message: { role: 'assistant', content: [{ type: 'text', text: 'Notice' }], stopReason: 'stop', timestamp: 124, originalReplyId } },
  ].map(row => JSON.stringify(row)).join('\n')
  await json(`${legacy}/restore`, { jsonl })
  check((await json(`${legacy}?compact=1&openui=2&collections=1`)).view.messages[0].originalReplyId === originalReplyId, 'owner handle')
  check((await json(`${legacy}/stats`)).contextUsage.tokens > 0, 'estimate legacy context without provider usage')
  check(!(await json(legacy)).view.messages[0].originalReplyId, 'legacy handle not projected by default')
  check((await json(`${legacy}/original-reply`, { originalReplyId })).text === 'withheld source', 'recover original')
  check((await mf.dispatchFetch(`https://test.invalid${legacy}/original-reply`, { method: 'POST', body: JSON.stringify({ originalReplyId }) })).status === 403, 'owner only')
  process.stdout.write('workerd: backup, purge and legacy migration OK\n')
  const digest = '/api/sessions/digest'
  const empty = await json(`${digest}/backup`)
  empty.saved.schedules = [{ ...item, paused: false, due: Date.now() + 1200 }]
  await json(`${digest}/restore`, empty)
  await mf.setOptions(convertV4MiniflareOptions({ ...options, bindings: { ...options.bindings, GITHUB_TOKEN: 'fixture' }, outboundService: githubFixture }))
  await until(() => json('/rail'), rail => rail.digest?.result)
  const daily = notices(await json(digest))
  check(daily.length === 1 && daily[0] === 'Project digest\nRelease review\nShipped. [redacted]', `private replies only: ${JSON.stringify(daily)}`)
  check(!(await json(`${digest}/shared`)).messages.length, 'digest stays private')
  const delivered = await json(`${digest}/backup`)
  check((await nextAlarm(digest, delivered)).length === 1, 'no repeat or empty-day notice after restore')
  process.stdout.write('workerd: cold alarm, private digest and resume cursor OK\n')
  const passed = await watch(1)
  check(!passed.items.length && passed.notice.includes('All required checks passed'), `optional failure: ${passed.notice}`)
  const failed = await watch(2)
  check(failed.items.length === 1 && failed.notice.includes('Still watching') && failed.notice.includes('• lint') && failed.notice.includes('• test') && !failed.notice.includes('optional'), `required checks: ${failed.notice}`)
  check((await nextAlarm(failed.session, await json(`${failed.session}/backup`))).length === 1, 'notify once per failing head')
  for (const pr of [3, 403]) {
    const stopped = await watch(pr)
    check(!stopped.items.length && stopped.notice.includes('Could not verify required checks. Watch stopped.'), `stop on incomplete or denied access: ${stopped.notice}`)
  }
  const none = await watch(5)
  check(!none.items.length && none.notice.includes('no required checks. Watch stopped.'), `no required rules: ${none.notice}`)
  const once = await watch(4, 'ci')
  check(once.notice.includes('Not all checks passed'), 'skipped and neutral are not success')
  process.stdout.write('workerd: required checks, GitHub read permissions and one-shot CI OK\n')
  let webRequests = 0
  options.outboundService = async request => {
    webRequests++
    const url = new URL(request.url)
    if (url.origin === 'https://mcp.exa.ai') {
      return Response.json({ result: { content: [{ text: 'Title: Example\nURL: https://example.org/\nText: matches the query.' }] } })
    }
    if (url.origin === 'https://example.org') {
      return new Response('<script>SECRET_SCRIPT</script><p>Cloud document</p>', { headers: { 'Content-Type': 'text/html' } })
    }
    return new Response(null, { status: 403 })
  }
  await restart()
  const adapters = '/api/sessions/adapt'
  async function adapterPrompt(text, chat = adapters) {
    await json(`${chat}/prompt`, { text })
    return until(() => json(chat), page => !page.view.running)
  }
  const call = (tool, args = {}, chat) => adapterPrompt(`tool:${tool} ${JSON.stringify(args)}`, chat).then(answer)
  await adapterPrompt('original-turn with a distinctive fact: violet tulips')
  const status = await call('acp_status')
  check(status.includes('turns'), `adapter loadout: ${status}`)
  const start = JSON.parse(status.slice(6)).turns[0].id
  const foldedReply = await call('compress', { start, end: start, summary: 'garden' })
  check(foldedReply.includes('Folded'), `fold: ${foldedReply}`)
  const foldId = Number(/id=(\d+)/.exec(foldedReply)[1])
  await restart()
  check((await call('acp_status')).includes('"folded":true'), 'active fold after restart')
  check((await call('search_context', { query: 'tulips' })).includes('original-turn'), 'search original')
  check((await call('decompress', { id: foldId })).includes('restored'), 'reversible fold')
  check(!(await call('acp_status')).includes('"folded":true'), 'unfold complete')
  const pageText = await call('fetch_content', { url: 'https://example.org' })
  check(pageText.includes('Cloud document') && !pageText.includes('SECRET_SCRIPT'), `bounded html: ${pageText}`)
  const responseId = /responseId=([\w-]+)/.exec(pageText)[1]
  check((await call('get_search_content', { responseId })).includes('Cloud document'), 'retrieve cached web content')
  check(!(await call('get_search_content', { responseId }, '/api/sessions/adapt2')).includes('Cloud document'), 'cache isolation')
  check((await call('web_search', { query: 'test' })).includes('matches the query'), 'Exa MCP')
  check((await call('source_check', { claim: 'test' })).includes('snippet'), 'source review')
  await call('fetch_content', { url: 'https://127.0.0.1/' })
  await call('fetch_content', { url: 'https://example.org/' }, '/api/sessions/disabled')
  check(webRequests === 3, 'private addresses and disabled tools never dispatch')
  check((await call('read_media', { path: 'docs/example.pdf' })).includes('Ran pdftotext'), 'device PDF extraction')
  check((await call('read_media', { path: '../not-allowed.mp4' })).includes('Invalid project media'), 'project paths only')
  check((await call('bg_run', { command: 'legacy-node' })).includes('bangent-node 0.5.0'), 'background rejection leaves no pending job')
  const receipt = await call('bg_run', { command: 'delayed' })
  const job = JSON.parse(receipt.slice(6))
  check(job.state === 'running', 'released conversation during job')
  check(!(await call('bg_status', {}, '/api/sessions/adapt2')).includes(job.id), 'job isolation')
  await restart()
  await until(() => json(adapters), page => notices(page).some(text => text.includes(job.id)))
  check((await call('bg_result', { id: job.id })).includes('Ran delayed'), 'resumed, not restarted')
  await json(`${adapters}/prompt`, { text: 'tool:bg_delegate {"task":"review sample"}' })
  const confirm = await until(() => json(adapters), page => page.view.dialogs.length)
  await json(`${adapters}/ui/${confirm.view.dialogs[0].id}`, { confirmed: true })
  const delegated = await until(() => json(adapters), page => notices(page).some(text => text.includes('bg_delegate')))
  check(notices(delegated).some(text => text.includes('bg_delegate: succeeded')), `delegate: ${notices(delegated)}`)
  process.stdout.write('workerd: Web Access, context edits, job ownership, cold completion and confirmed reviews OK\n')
  options.bindings = {}
  options.outboundService = providerFixture
  await restart()
  await providerChecks({ send, json, check, until, answer, restart })
  options.outboundService = tuningFixture
  options.bindings = { OPENAI_API_KEY: 'sk-fixture-only', ANTHROPIC_API_KEY: 'fixture-only', GEMINI_API_KEY: 'fixture-only' }
  await restart()
  const mixed = (await json(`${path}/choices`)).models
  check(['openai', 'anthropic', 'google', 'custom-0'].every(id => mixed.some(model => model.provider === id)) &&
    !JSON.stringify(mixed).includes('fixture-only'), 'built-in Worker bindings coexist with custom models')
  process.stdout.write('workerd: built-in and custom provider coexistence OK\n')
  await tuningChecks({ send, json, check, until, answer, restart })
} finally {await mf.dispose()}
