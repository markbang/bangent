import { arm, counts, signIn } from './driver'
import { withGuard } from './guard'
import type { Counts } from './gateway'
import { edit, editSample, isCodeIntent, readTask, samplePlan, verifyPreview } from './browser-actions'
import type { Change, Sample } from './browser-actions'
import { observe } from './browser-events'
import { photograph } from './browser-frames'
import { readPage, state, watchPage } from './browser-page'
import { clockFields } from './clock'
import { clockReview, readActions, verifyClock } from './clock-evidence'
import type { ClockEvidence } from './clock-evidence'
import { metricPlan } from './metric'
import type { Measurement } from './metric'
import { linkage, readMedia, sameStructure } from './metric-media'
import type { Medium } from './metric-media'
import { verifySection } from './section'
import type { Section } from './section'
import { survey } from './section-page'
import { readSource, wantsSource } from './source'
import { Rejected, requireThat } from './text'

function balance(meter: Counts, n: number, armed = false) {
  requireThat(!meter.failed && meter.armed === armed && meter.catalog === 1 && [meter.attempts, meter.reserved, meter.sdkCalls,
    meter.fetchAttempts, meter.posts, meter.metas, meter.completed].every(value => value === n), 'unbalanced')
}

type State = Awaited<ReturnType<typeof state>>
type Point = State & { phase: string; at: number; clicks: number; prompts: number; settled: number; counts: Counts;
  clock?: ClockEvidence; source?: Awaited<ReturnType<typeof readSource>>; section?: Section; sample?: Sample | Measurement; media?: Array<Medium>; linkage?: ReturnType<typeof linkage> }
type Turn = { user: string; reply: string }
const values = (view: State) => view.controls.map(({ label, kind, value }) => ({ label, kind, value }))

function sameMetric(before: Point, after: Point) {
  const fields = (view: Point) => view.controls.map(({ x, y, width, height, ...field }) => field)
  requireThat(!!before.media && Bun.deepEquals(before.media, after.media) && Bun.deepEquals(fields(before), fields(after)) &&
    Bun.deepEquals(before.tables, after.tables) && Bun.deepEquals(before.charts, after.charts) &&
    Bun.deepEquals(before.replies, after.replies), 'metric-drift')
}

async function main() {
  const directory = process.env.LIVE_EVIDENCE ?? ''
  requireThat(!!directory && directory === `${process.cwd()}/evidence`, 'evidence-directory')
  const points: Array<Point> = [], turns: Array<Turn> = [], shots: Array<string> = []
  const frames: Parameters<typeof photograph>[4] = []
  const documents: Array<Awaited<ReturnType<typeof readPage>>> = []
  let wire: Awaited<ReturnType<typeof observe>> | undefined
  let intent = '', stage = 'input', reason = ''
  try {
    const task = readTask(await Bun.stdin.text())
    const periods = task.clock && task.target && { morning: task.target, afternoon: task.clock.afternoon }
    intent = task.intent
    const example = isCodeIntent(task.intent) ? task.intent : undefined
    const sourceIntent = example && wantsSource(example, task.prompt) ? example : undefined
    const negative = intent === 'text' || !!example
    const interactive = !negative && intent !== 'plan'
    stage = 'browser'
    await withGuard(async ({ context, baseURL, newPage, check, transition }) => {
      await signIn(context.request)
      balance(await counts(), 0)
      const page = await newPage()
      const monitor = await observe(page, !!example)
      wire = monitor
      await watchPage(page, !!example)
      const composer = page.getByTestId('composer-input')
      const send = page.getByTestId('send-button')
      const sheet = page.getByTestId('openui')
      const add = sheet.getByRole('button', { name: '将修改带入消息', exact: true })
      let documentIndex = 0
      const guard = () => {check(); monitor.check()}
      async function inspect() {
        const reading = await readPage(page)
        documents[documentIndex] = reading
        requireThat(!reading.unsafe && !reading.leaks, 'unsafe-display')
        if (negative) {requireThat(!reading.frames.some(f => f.widgets), 'unexpected-widget')}
        guard()
        return documents.reduce((sum, data) => sum + data.clicks.length, 0)
      }
      async function point(phase: string, n: number) {
        const clicks = await inspect()
        const view = await state(page)
        const meter = await counts()
        const { prompts, settled } = monitor.stats
        const reading: Point = { phase, at: Date.now(), ...monitor.stats, clicks, counts: meter, ...view }
        points.push(reading)
        if (task.metric && n) {reading.media = await readMedia(sheet)}
        balance(meter, n)
        requireThat(clicks === n && prompts === n && settled === n && !view.pending && view.users.length === n, 'page-counts')
        if (phase === 'answer' || phase === 'fallback') {
          monitor.timeline.push({ at: reading.at, type: phase, turn: n, pageControls: view.controls.length })
        }
        return reading
      }
      async function shoot(phase: Parameters<typeof photograph>[2]) {
        await photograph(page, directory, phase, shots, frames, async () => {await inspect()})
      }
      async function ready(n: number) {
        await page.waitForFunction(expected => document.querySelector('main[aria-busy=false]') &&
          document.querySelector('[data-testid=composer-input]:enabled') &&
          !document.querySelector('[data-testid=stop-button],[data-testid=pending-message],[data-testid=awaiting-response]') &&
          document.querySelectorAll('[data-testid=turn-metrics]').length === expected &&
          document.querySelectorAll('[data-testid=assistant-text]').length === expected, n)
        if (n && !negative) {
          try {await sheet.waitFor({ state: 'visible' })} catch {
            if (!documentIndex && !shots.length && await page.getByTestId('assistant-text').isVisible()) {
              await point('fallback', n)
              await shoot('answer')
            }
            throw new Rejected('missing-widget')
          }
        }
      }
      let initial: Section | undefined, editedSection: Point | undefined
      async function readSection(history = false) {
        requireThat(!!task.section && !!task.target && typeof task.value === 'string', 'section')
        const unsent = history && task.followUp === undefined
        const section = await survey(sheet, task.target, unsent ? initial?.visits[0].active : undefined, periods?.afternoon)
        if (initial) {verifySection(initial, section, unsent ? initial.pick.value : task.value)}
        guard()
        return section
      }
      async function recordSection(view: Point, section: Section) {
        view.section = section
        if (!periods) {return}
        view.clock = { fields: clockFields(section.areas, section.entries, periods, section.visits) }
        if (view.replies.length === 2) {
          requireThat(await page.getByTestId('assistant-text').nth(1).isVisible(), 'clock-reply')
          view.clock.actions = await readActions(page)
          requireThat(!view.preview && !await composer.inputValue() && await send.isDisabled() && await add.isDisabled(), 'clock-draft')
          view.clock.review = clockReview(section, periods, view.replies[1], view.clock.actions)
        }
      }
      async function sendTurn(text: string, change?: Change, preview?: string) {
        const n = turns.length
        stage = 'compose'
        monitor.compose(text)
        if (text) {await composer.fill(text)}
        requireThat(await composer.inputValue() === text, 'composer-text')
        await send.click({ trial: true })
        const before = await point('before-arm', n)
        if (change) {requireThat(!!preview && before.preview === preview, 'preview-drift')}
        if (editedSection) {requireThat(Bun.deepEquals(values(before), values(editedSection)), 'section-compose')}
        stage = 'send'
        const submit = async () => {
          guard()
          balance(await arm(), n, true)
          monitor.expect({ text, change })
          guard()
          await send.click()
          requireThat(await inspect() === n + 1, 'send-click')
          stage = 'events'
          try {await monitor.wait()} finally {documents[documentIndex] = await readPage(page)}
        }
        if (change) {await transition(page, 'edit', submit)}
        else {await submit()}
        stage = 'answer'
        await ready(n + 1)
        const section = initial && await readSection()
        const view = await point('answer', n + 1)
        if (section) {await recordSection(view, section)}
        const user = view.users[n], reply = view.replies[n]
        requireThat(user === [text, preview].filter(Boolean).join('\n\n') && !!reply?.trim(), 'message')
        turns.push({ user, reply })
        await shoot(n ? 'follow' : 'answer')
        return view
      }
      stage = 'home'
      await page.goto(baseURL)
      await page.getByTestId('empty-state').waitFor()
      await ready(0)
      await point('ready', 0)
      const first = await sendTurn(task.prompt)
      const address = page.url()
      requireThat(/^\/s\/[\w-]+$/.test(new URL(address).pathname), 'session-url')
      const code = page.getByTestId('code-block')
      const snippets = await code.locator('code').allTextContents()
      if (example) {
        requireThat(snippets.length > 0 && snippets.every(s => !!s.trim()) && await code.getByTestId('code-copy').count() === snippets.length, 'copyable-code')
        if (sourceIntent) {first.source = await readSource(page.getByTestId('assistant-text'), first.replies[0], sourceIntent)}
      }
      let saved = first
      if (interactive) {
        stage = 'local-edit'
        requireThat(await send.isDisabled() && await add.isDisabled(), 'initial-edits')
        monitor.local()
        if (task.section) {
          initial = await readSection()
          await recordSection(first, initial)
          requireThat(await send.isDisabled() && await add.isDisabled() && !await composer.inputValue(), 'section-initial')
        }
        const record = (reading: Point, sample: Sample) => {
          const field = reading.controls[sample.index], original = first.controls[sample.index]
          requireThat(!!field && !field.disabled && !field.unavailable && field.label === original.label && field.kind === original.kind &&
            field.min === original.min && field.max === original.max && field.step === original.step && Bun.deepEquals(field.options, original.options) &&
            field.value === sample.display, 'sample-reading')
          if (task.metric) {
            requireThat(!!reading.media && !!first.media && Bun.deepEquals(sample, metricPlan(reading.controls, task.metric, task.target)[0]), 'metric-point')
            sameStructure(first.media, reading.media)
          } else {requireThat(reading.tables.some(t => t.rows.length) && reading.charts.some(c => c.shapes.length), 'sample-reading')}
          reading.sample = sample
        }
        async function localEdit(phase: 'sample' | 'edited', previous: Point, sample?: Sample) {
          const change = sample ? await editSample(sheet, previous.controls, sample) : await edit(sheet, task, initial?.pick)
          const edited = await point(phase, 1)
          requireThat(await send.isDisabled() && await add.isEnabled(), 'local-edits')
          if (task.metric) {requireThat(!edited.preview && !await composer.inputValue(), 'metric-draft')}
          if (sample) {record(edited, sample)}
          if (phase === 'edited' && task.metric) {
            requireThat(!!previous.media && !!edited.media, 'metric-media')
            edited.linkage = linkage(previous.media, edited.media)
          }
          await shoot(phase)
          return { change, edited }
        }
        let previous = first, final: Sample | undefined
        const plan = task.metric ? metricPlan(first.controls, task.metric, task.target) :
          task.samples && samplePlan(first.controls, task.samples, task.target)
        if (plan) {
          const [start, end] = plan
          if (first.controls[start.index].value === start.display) {record(first, start)}
          else {previous = (await localEdit('sample', first, start)).edited}
          final = end
        }
        const { change, edited } = await localEdit('edited', previous, final)
        if (initial) {
          editedSection = edited
          requireThat(!edited.preview && !await composer.inputValue(), 'section-draft')
          await recordSection(edited, await readSection())
        }
        stage = 'preview'
        await add.tap()
        const preview = await point('preview', 1)
        requireThat(!!preview.preview && preview.focus.id === 'composer-input' && await send.isEnabled(), 'preview')
        verifyPreview(change, preview.preview)
        if (task.metric) {
          requireThat(!await composer.inputValue(), 'metric-draft')
          sameMetric(edited, preview)
        } else if (final) {
          requireThat(Bun.deepEquals(values(preview), values(edited)) && Bun.deepEquals(preview.tables, edited.tables) &&
            Bun.deepEquals(preview.charts, edited.charts), 'sample-preview')
        }
        if (initial) {
          requireThat(!await composer.inputValue() && Bun.deepEquals(values(preview), values(edited)), 'section-preview')
        }
        await shoot('preview')
        if (initial) {await recordSection(preview, await readSection())}
        if (task.followUp !== undefined) {
          saved = await sendTurn(task.followUp, change, preview.preview)
          requireThat(Bun.deepEquals(values(saved), values(edited)), 'confirmed-fields')
          if (task.metric) {requireThat(Bun.deepEquals(saved.media, edited.media), 'confirmed-media')}
        }
      }
      stage = 'history'
      await inspect()
      documentIndex++
      monitor.history()
      await transition(page, 'history', () => page.reload())
      await ready(turns.length)
      const section = initial && await readSection(true)
      await shoot('history')
      const history = await point('history', turns.length)
      if (section) {await recordSection(history, section)}
      requireThat(page.url() === address && !history.preview && Bun.deepEquals(history.users, turns.map(t => t.user)) &&
        Bun.deepEquals(values(history), values(saved)) && Bun.deepEquals(history.replies, saved.replies) &&
        (!example || Bun.deepEquals(await code.locator('code').allTextContents(), snippets)), 'history-drift')
      if (sourceIntent) {
        history.source = await readSource(page.getByTestId('assistant-text'), history.replies[0], sourceIntent)
        requireThat(Bun.deepEquals(first.source, history.source), 'source-history')
        await inspect()
      }
      if (task.metric) {
        requireThat(!await composer.inputValue() && await send.isDisabled() && await add.isDisabled(), 'metric-reopen')
        sameMetric(saved, history)
      }
      if (periods) {
        requireThat(typeof task.value === 'string', 'clock-value')
        verifyClock(points, periods, task.value, task.followUp !== undefined)
      }
      requireThat(monitor.stats.creates === 1 && turns.length === (task.followUp === undefined ? 1 : 2), 'turn-count')
      guard()
    }, { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, hasTouch: true, locale: 'zh-CN', colorScheme: 'light' },
    entry => {
      const row = { at: Date.now(), stage, ...entry }
      wire?.timeline.push(row)
    })
    wire?.check()
  } catch (error) {
    reason = error instanceof Error && /^guard:[a-z-]+$/.test(error.message) ? error.message : Rejected.reason(error, stage)
    process.exitCode = 1
  }
  const stats = wire?.stats
  await Bun.write(`${directory}/browser.json`, JSON.stringify({ version: 1, ok: !reason, reason: reason || 'ok', intent,
    ...stats, clicks: documents.reduce((sum, d) => sum + d.clicks.length, 0),
    leaks: documents.reduce((sum, d) => sum + d.leaks, stats?.leaks ?? 0),
    turns, points, shots, frames, documents, timeline: wire?.timeline }))
}

if (import.meta.main) {await main()}
