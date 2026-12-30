import { lstatSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isCodeIntent, quantity } from './browser-actions'
import type { Counts } from './gateway'
import { verifySource, wantsSource } from './source'
import { object, Rejected, requireThat } from './text'
import type { Message } from './text'

const shot = /^(answer|sample|edited|preview|follow|history)-(1440|390)-(light|dark)-(page|reply)(?:-([2-9]|[1-9]\d))?\.png$/
const browserKeys = new Set(['version', 'ok', 'reason', 'intent', 'clicks', 'prompts', 'settled', 'toolEvents', 'unexpected', 'leaks',
  'reads', 'drafts', 'acks', 'creates', 'fileChecks', 'turns', 'points', 'shots', 'frames', 'documents', 'timeline'])

export function userDigest(messages: Array<Message>) {
  const last = messages.at(-1)
  requireThat(last?.role === 'user', 'latest-user')
  const text = typeof last.content === 'string' ? last.content : last.content.map(b => b.text).join('')
  requireThat(!!text.trim(), 'empty-user')
  return Bun.SHA256.hash(text, 'hex')
}

function browserReport(data: Buffer) {
  const value: unknown = JSON.parse(data.toString('utf8'))
  requireThat(object(value) && Object.keys(value).every(key => browserKeys.has(key)) && value.version === 1 &&
    typeof value.ok === 'boolean' && typeof value.reason === 'string' && /^(guard:)?[a-z-]+$/.test(value.reason), 'browser-format')
  const json = JSON.stringify(value)
  requireThat(!/"(?:authorization|headers|cookie|password|token|storageState|thinking|raw|request|response|messages)":|@example\.test|Bearer\s+\S+|\/tmp\/bangent-live-/i.test(json), 'unsafe-browser-report')
  return value
}

function checkShot(name: string, data: Buffer) {
  requireThat(data.length > 44, 'png')
  const width = data.readUInt32BE(16), height = data.readUInt32BE(20)
  requireThat(data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' && data.toString('ascii', 12, 16) === 'IHDR' &&
    data.subarray(-12).toString('hex') === '0000000049454e44ae426082' && width > 0 && height > 0, 'png')
  const wide = name.includes('-1440-')
  const w = wide ? 1440 : 390, h = wide ? 900 : 844
  requireThat(name.includes('-page') ? width === w && height === h : width <= w && height <= h, 'viewport')
}

// Only the reviewed driver's display report and screenshots survive teardown, even on failure.
export function collect(source: string, destination: string) {
  requireThat(realpathSync(source) === source, 'evidence-root')
  let failure = ''
  for (const name of readdirSync(source)) {
    try {
      requireThat(name === 'browser.json' || shot.test(name), 'unexpected-evidence')
      const file = join(source, name)
      const stat = lstatSync(file)
      requireThat(stat.isFile() && stat.nlink === 1, 'evidence-file')
      const bytes = readFileSync(file)
      if (name === 'browser.json') {browserReport(bytes)} else {checkShot(name, bytes)}
      writeFileSync(join(destination, name), bytes, { flag: 'wx', mode: 0o600 })
    } catch (error) {failure ||= Rejected.reason(error, 'evidence-copy')}
  }
  if (failure) {throw new Rejected(failure)}
}

export function verifyBrowser(directory: string, digests: Array<string>, counts: Counts) {
  const report = browserReport(readFileSync(join(directory, 'browser.json')))
  const { edited, extra } = verifyFacts(report, digests, counts)
  const { shots } = report
  const actual = readdirSync(directory).filter(name => shot.test(name))
  requireThat(Array.isArray(shots) && shots.length === actual.length && actual.every(name => shots.includes(name)), 'shot-list')
  const expected = frameList(report.frames, edited, counts.sdkCalls, extra)
  requireThat(shots.length === expected.length && expected.every(({ name }) => shots.includes(name)), 'shot-missing')
  for (const { name, width, height } of expected) {
    const bytes = readFileSync(join(directory, name))
    requireThat(bytes.readUInt32BE(16) === width && bytes.readUInt32BE(20) === height, 'shot-size')
  }
}

const pixel = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n)

export function frameList(frames: unknown, edited: boolean, turns: number, extra = false) {
  requireThat(Array.isArray(frames), 'frames')
  const files = []
  let index = 0
  for (const phase of ['answer', ...(extra ? ['sample'] : []), ...(edited ? ['edited', 'preview'] : []), ...(turns === 2 ? ['follow'] : []), 'history']) {
    for (const width of [1440, 390]) {
      const height = width === 1440 ? 900 : 844
      for (const theme of ['light', 'dark']) {
        let covered = 0, total = 0, origin = 0
        for (let part = 1; ; part++) {
          const frame: unknown = frames[index++]
          requireThat(part <= 99 && object(frame) && frame.phase === phase && frame.width === width && frame.height === height &&
            frame.dark === (theme === 'dark') && frame.part === part && frame.unsafe === false && pixel(frame.scrollTop) &&
            pixel(frame.top) && pixel(frame.bottom) && frame.top >= 0 && frame.bottom <= height, 'shot-frame')
          const { box, clip } = frame
          requireThat(object(box) && object(clip) && pixel(box.y) && pixel(box.height) && pixel(clip.x) && pixel(clip.y) &&
            pixel(clip.width) && pixel(clip.height) && clip.width > 0 && clip.height > 0 && clip.x === box.x && clip.width === box.width &&
            clip.x >= 0 && clip.x + clip.width <= width && clip.y >= frame.top && clip.y + clip.height <= frame.bottom, 'shot-clip')
          if (part === 1) {total = box.height; origin = box.y + frame.scrollTop}
          const from = clip.y - box.y, end = from + clip.height
          requireThat(box.height === total && box.y + frame.scrollTop === origin && from >= 0 && from <= covered &&
            end > covered && end <= total, 'shot-gap')
          const stem = `${phase}-${width}-${theme}`, suffix = part === 1 ? '' : `-${part}`
          files.push({ name: `${stem}-page${suffix}.png`, width, height }, { name: `${stem}-reply${suffix}.png`, width: clip.width, height: clip.height })
          if (end === total) {break}
          covered = end
        }
      }
    }
  }
  requireThat(index === frames.length, 'extra-frame')
  return files
}

function verifySamples(points: Array<unknown>, intent: unknown) {
  const initial = points[2], next = points[3]
  const extra = object(next) && next.phase === 'sample'
  const marked = points.filter(p => object(p) && p.sample !== undefined)
  if (!extra && !marked.length) {return false}
  requireThat(intent === 'number' && marked.length === 2 && marked[0] === (extra ? next : initial) && marked[1] === points[extra ? 4 : 3] &&
    object(initial) && Array.isArray(initial.controls), 'sample-points')
  const controls = initial.controls
  const readings = marked.map(point => {
    requireThat(object(point) && object(point.sample) && Array.isArray(point.controls), 'sample-point')
    const { index, value, display } = point.sample
    requireThat(pixel(index) && typeof value === 'number' && Number.isFinite(value) && typeof display === 'string', 'sample-format')
    const field = point.controls[index], original = controls[index]
    requireThat(object(field) && object(original) && original.disabled === false && field.disabled === false && !original.unavailable &&
      !field.unavailable && field.label === original.label && field.kind === original.kind && field.value === display && quantity(display) === value, 'sample-value')
    return { index, value }
  })
  const [a, b] = readings
  const field = controls[a.index]
  requireThat(a.index === b.index && a.value !== b.value && object(field) && typeof field.value === 'string', 'sample-order')
  const start = quantity(field.value)
  requireThat(Number.isFinite(start) && (extra ? start !== a.value && start !== b.value : start === a.value), 'sample-order')
  return extra
}

export function verifyFacts(report: ReturnType<typeof browserReport>, digests: Array<string>, counts: Counts) {
  const { turns, points, intent } = report
  const n = counts.sdkCalls
  requireThat(report.ok === true && report.reason === 'ok' && report.toolEvents === 0 && report.unexpected === 0 && report.leaks === 0 &&
    report.clicks === n && report.prompts === n && report.settled === n && digests.length === n && Array.isArray(turns) && turns.length === n &&
    Array.isArray(points), 'browser-totals')
  const edit = intent === 'number' || intent === 'checklist' || intent === 'edit'
  requireThat(edit || (n === 1 && (intent === 'text' || isCodeIntent(intent) || intent === 'plan')), 'intent')
  const extra = verifySamples(points, intent)
  const phases = ['ready', 'before-arm', 'answer', ...(extra ? ['sample'] : []), ...(edit ? ['edited', 'preview'] : []),
    ...(n === 2 ? ['before-arm', 'answer'] : []), 'history']
  let completed = 0, preview = ''
  requireThat(points.length === phases.length, 'checkpoints')
  for (const [i, point] of points.entries()) {
    requireThat(object(point) && point.phase === phases[i] && object(point.counts), 'checkpoint')
    if (point.phase === 'answer') {completed++}
    if (point.phase === 'preview') {
      requireThat(typeof point.preview === 'string' && !!point.preview, 'preview')
      preview = point.preview
    }
    const c = point.counts
    requireThat(c.catalog === 1 && c.armed === false && c.failed === false && [point.clicks, point.prompts, point.settled,
      c.attempts, c.reserved, c.sdkCalls, c.fetchAttempts, c.posts, c.metas, c.completed].every(v => v === completed), 'checkpoint-counts')
    if (point.phase === 'history') {requireThat(Bun.deepEquals(counts, c), 'history-counts')}
  }
  for (const [i, turn] of turns.entries()) {
    requireThat(object(turn) && typeof turn.user === 'string' && typeof turn.reply === 'string' && !!turn.reply.trim() &&
      Bun.SHA256.hash(turn.user, 'hex') === digests[i], 'visible-user-mismatch')
    if (isCodeIntent(intent) && wantsSource(intent, turn.user)) {verifySource(turn.reply, points[2], points.at(-1), intent)}
    if (i > 0) {requireThat(turn.user === preview || turn.user.endsWith(`\n\n${preview}`), 'submitted-preview')}
  }
  return { edited: edit, extra }
}
