import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { bindery } from './clock-fixture'
import { gateway } from './gateway'
import type { Factory } from './gateway'
import { loopback, origin, prepare } from './isolated'
import { ports, runProduct } from './run'
import { exhibitions } from './section-fixture'
import { openCase } from './supervisor'
import { maxBytes, model, provider, Rejected, requireThat } from './text'

const mode = Bun.argv[3] ?? 'edit'
const checklist = mode === 'checklist'
const code = mode === 'code' || mode === 'code-openui' || mode === 'code-openui-explicit' || mode === 'code-openui-tutorial'
const lanterns = `root = Col([title, groups, cord, total, bars, table, area, ring, note])
$groups = 4
$cord = "棉线"
$note = "逐组点收"
lamps = Data([["青鹭", 3 * $groups], ["白兔", 9], ["红枫", 6]])
title = Title("纸灯课 · 展架清点")
groups = Slider($groups, "青鹭组数", 1, 8, 1, "组")
cord = Select($cord, ["棉线", "麻线"], "吊线")
total = Badge("合计：" + @Sum(lamps, 2))
bars = Chart("bar", "展灯数量", lamps)
table = Table(["样式", "盏数"], lamps)
area = Chart("area", "各式对照", lamps)
ring = Chart("donut", "数量占比", lamps)
note = Input($note, "交接", "text")`
const equipment = `root = Col([packed, crate, count, lead])
$packed = false
$crate = "竹筐"
$count = 3
$lead = "小北"
packed = Checkbox($packed, "贴封条")
crate = RadioGroup($crate, ["竹筐", "木箱"], "容器")
count = Input($count, "箱数", "number")
lead = Input($lead, "领用人", "text")`
const film = `root = Col([frames, area])
$frames = 0
frames = Slider($frames, "追加底片", 0, 4, 1, "帧")
area = Table(["规格", "总面积 cm²"], [["方形", 25 * (9 + $frames)]])`
const lens = `root = Col([lens, graph])
$lens = "40 mm"
lens = ${mode === 'metric-select' ? 'Select' : 'SegmentedControl'}($lens, ["24 mm", "40 mm", "64 mm"], "镜头焦距")
graph = Chart("bar", "焦距对照", [["试拍", $lens == "24 mm" ? 24 : ($lens == "40 mm" ? 40 : 64)], ["参照", 50]])`
const darkroom = `root = Col([time, total])
$time = 1
time = Input($time, "曝光（秒）", "number")
total = Table(["相纸", "累计秒数"], [["哑面", 3 * $time]])`
const synthetic = new Map([
  ['metric-table', film], ['metric-chart', lens], ['metric-select', lens], ['metric-input', darkroom],
])
const clock = bindery.get(mode)
const sheet = clock?.sheet ?? exhibitions.get(mode) ?? synthetic.get(mode) ?? (mode === 'number' ? lanterns : mode === 'controls' ? equipment : checklist ? `root = Col([items])
$items = []
items = Collection($items, "道具")` : `root = Col([title, room, day])
$room = "白桦厅"
$day = "周六"
title = Title("朗读会")
room = Input($room, "场地", "text")
day = Input($day, "日期", "text")`)

// Only the SDK is synthetic. Return Pi's per-run delimiter in the streamed reply, never edit the request.
const fixture: Factory = ({ baseUrl, fetch: send }) => {
  let turn = 0
  return {
    models: { async list({ spaceId }) {
      await send(`${baseUrl}/api/models?spaceId=${spaceId}`, {})
      return { test: [{ provider, id: model, model: { credential: 'platform' } }] }
    } },
    space: id => ({ async *streamCompletion(input, { signal }) {
      await send(`${baseUrl}/api/spaces/${id}/completions`, {
        method: 'POST', headers: { Accept: 'text/event-stream', 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...input, stream: true }), signal,
      })
      const system = input.messages.find(m => m.role === 'system')?.content
      const marker = typeof system === 'string' && system.match(/⟪[0-9a-f-]+:view⟫/)?.[0]
      requireThat(!!marker, 'fixture-envelope')
      const completionId = crypto.randomUUID()
      const meta = { completionId, model, provider, systemPromptPath: null }
      const first = clock ? ['装订坊交接：', '请核对各班工序。'] : exhibitions.has(mode) ? ['布展交接：', '在下方核对物料与展台。'] :
        synthetic.has(mode) ? ['暗房试验：', '在底稿上核对读数。'] :
        mode === 'number' ? ['纸灯课清点：青鹭灯按组分发，', '每组三盏。白兔灯九盏、红枫灯六盏不变。'] :
        mode === 'controls' ? ['道具装箱：', '核对容器、箱数和领用人。'] :
        checklist ? ['道具：', '逐行填写，已备好打勾。'] : ['朗读会：', '周六，白桦厅。']
      const next = clock ? [clock.reply, ...(clock.proposal ? [`\n${marker}\n`, clock.proposal, '\n⟪/view⟫'] : [])] :
        exhibitions.has(mode) ? ['陶器区改为双人值守。', '摄影区保留裱框台和两盏灯。'] :
        checklist || mode === 'controls' ? ['道具单已核对，', '按更新后的清单交接。'] :
        mode === 'number' ? ['青鹭灯按五组分发，一共十五盏。', '白兔灯九盏、红枫灯六盏，三种合计三十盏。'] : ['周六，', '青松厅。']
      const chunks = mode === 'code-openui' ? ['调整追加的底片帧数，表格会重新计算面积。\n\n```\n', film, '\n```'] :
        mode === 'code-openui-explicit' ? ['调整追加的底片帧数，表格会重新计算面积。\n\n```openui\n', film, '\n```'] :
        mode === 'code-openui-tutorial' ? ['调整追加的底片帧数，表格会重新计算面积。\n\n```\n', film, '\n```\n\n每帧占 25 平方厘米。把追加帧数从 0 改成 1，总面积就从 225 变成 250 平方厘米。'] :
        mode === 'code' ? ['翻转纸牌的次序，不改变原数组。\n\n```js\n', 'const flip = cards => cards.toReversed()\n```'] :
        ++turn === 1 ? [...first, `\n${marker}\n`, sheet, '\n⟪/view⟫'] : next
      yield { type: 'meta', ...meta }
      for (const text of chunks) {yield { type: 'delta', text }}
      const message = { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: chunks.join('') }] }
      yield { type: 'done', completionId, message, usage: null }
      return { ...meta, message, usage: null }
    } }),
  }
}

const chrome = process.env.CHROMIUM_PATH
requireThat(import.meta.main && process.env.BANGENT_READY_CHECK === 'offline' && !process.env.CI && !!chrome &&
  !Object.keys(process.env).some(key => key.startsWith('COHUB_') || key.startsWith('BANGENT_LIVE_')), 'offline-only')
const root = mkdtempSync('/tmp/bangent-rehearsal-')
let reason = 'startup'
try {
  const budget = mkdtempSync(join(root, 'slots-'))
  const singleNumber = mode === 'number' && Bun.argv[4] === '1' && Bun.argv.length === 5
  const followList = checklist && Bun.argv[4] === '2' && Bun.argv.length === 5
  const singleMetric = synthetic.has(mode) && Bun.argv.length === 4
  const section = (exhibitions.has(mode) || !!clock) && Bun.argv.length === 4
  requireThat(section || singleMetric || Bun.argv.length === 3 || (Bun.argv.length === 4 && (checklist || mode === 'number' || code || mode === 'controls')) ||
    singleNumber || followList, 'usage')
  const audit = openCase(Bun.argv[2], budget, (checklist && !followList) || code || singleNumber || singleMetric || mode === 'section-group' ? 1 : 2)
  const keys = { pi: crypto.randomUUID(), control: crypto.randomUUID() }
  const target = crypto.randomUUID()
  const gate = gateway(fixture, { spaceId: target, target }, keys, budget, audit.evidence, async () =>
    new Response(null, { headers: { 'content-type': 'text/event-stream' } }))
  try {
    audit.begin()
    audit.evidence.record({ at: Date.now(), event: 'synthetic-sdk', checklist, mode })
    const error = () => {gate.fail(new Rejected('gateway')); return new Response(null, { status: 400 })}
    const bridge = Bun.serve({ hostname: loopback, port: 0, idleTimeout: 0, maxRequestBodySize: maxBytes, error,
      fetch(req, server) {
        requireThat(!!server.port, 'bridge-port')
        return gate.handle(req, origin(server.port))
      },
    })
    try {
      requireThat(!!bridge.port, 'bridge-port')
      const env = prepare(root, keys, { ...await ports(), bridge: bridge.port }, realpathSync(chrome))
      const control = Bun.serve({ unix: env.driver.LIVE_CONTROL_SOCKET, maxRequestBodySize: 1024, fetch: gate.control, error })
      try {
        const signal = AbortSignal.any([gate.stop.signal, AbortSignal.timeout(90_000)])
        await runProduct(env, join(import.meta.dir, 'browser.ts'), signal, gate.stop, gate.seal)
      } finally {
        await control.stop(true)
        await audit.evidence.collect(env.driver.LIVE_EVIDENCE)
      }
      audit.verify(gate.verify())
      reason = 'ok'
    } finally {await bridge.stop(true)}
  } catch (error) {reason = gate.failure ?? Rejected.reason(error, 'rehearsal')}
  finally {gate.stop.abort(); audit.finish(reason)}
} catch (error) {reason = Rejected.reason(error, 'startup')}
finally {rmSync(root, { recursive: true, force: true })}
process.stdout.write(`Offline Pi rehearsal: ${reason}\n`)
if (reason !== 'ok') {process.exitCode = 1}
