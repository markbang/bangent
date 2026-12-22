import type { Page, TestFixture } from '@playwright/test'

type Stage = 'start' | 'navigate' | 'open' | 'scope' | 'actions' | 'menu' | 'invalidName' | 'cancel' | 'checkFile' | 'confirmName' | 'confirm' | 'verify' | 'reload' | 'done'
export const stages = new WeakMap<Page, (stage: Stage) => void>()

// The test timeout can win while click is still pending. Keep evidence in the
// worker and report from fixture teardown, without a final trip to the renderer.
export const diagnoseDeletion: TestFixture<Page, { page: Page }> = async ({ page }, provide, info) => {
  const start = performance.now()
  const ms = () => Math.round(performance.now() - start)
  const steps: Array<[number, Stage]> = [[0, 'start']]
  const changes: Array<Array<number>> = []
  let lastTick = 0
  let maxGap = 0
  let gapEnd = 0
  const tick = () => {
    const now = ms()
    if (now - lastTick > maxGap) {
      maxGap = now - lastTick
      gapEnd = now
    }
    lastTick = now
  }
  const timer = setInterval(tick, 250)
  let lastSample: Array<number> | undefined
  const receive = async (row: Array<number>) => {
    if (!stages.has(page) || !Array.isArray(row) || row.length !== 16 ||
      !row.every((value, i) => Number.isSafeInteger(value) && value >= 0 && value <= (i < 2 || i >= 14 ? 120_000 : 255))) {return false}
    const sample = [ms(), ...row]
    // Fresh box times alone update the last sample, not the change history.
    if (row[2] || !lastSample || (row[1] > 500 && row[1] > lastSample[2]) || sample.slice(4, -2).some((value, i) => value !== lastSample?.[i + 4])) {
      if (changes.length === 20) {changes.splice(changes.findIndex((item, i) => i >= 4 && !item[3]), 1)}
      changes.push(sample)
    }
    lastSample = sample
    return true
  }
  stages.set(page, stage => {
    steps.push([ms(), stage])
    if (stage === 'open') {
      void page.evaluate(observeSheet, receive, { exposeFunctions: true }).catch(() => {})
    }
  })
  try {
    await provide(page)
  } finally {
    clearInterval(timer)
    stages.delete(page)
  }
  if (info.status !== 'failed' && info.status !== 'timedOut') {return}
  try {
    tick()
    process.stderr.write(`narrow-deletion ${JSON.stringify({
      status: info.status, testMs: info.duration, bodyMs: ms(), workerMaxGapMs: maxGap, gapEnd, steps,
      fields: 'workerMs pageMs pageMaxGapMs event focus [generation detached lastMotion lastView blocked]x2(sheet,actions) sheetBoxPageMs actionsBoxPageMs',
      event: '0 sample 1 actionsClickCapture 2 dialogFormButtonClickCapture 3 nextFrame', focus: '0 body 1 actions 2 sheet 3 opener 4 dialog 5 other',
      motion: '0 unknown 1 firstBox 2 changed 3 repeatedBox', inView: '0 unknown 1 none 2 some',
      changes, lastSample: lastSample ?? 'unobserved',
    })}\n`)
  } catch { /* Diagnostics must never replace the test error. */ }
}

function observeSheet(send: (row: Array<number>) => Promise<boolean>) {
  const start = performance.now()
  let lastTick = start
  let maxGap = 0
  let stopped = false
  const body = document.body
  const boxes = new IntersectionObserver(entries => sample(0, entries))
  const lastBoxMs = [0, 0]
  const track = (slot: 0 | 1) => {
    let previous: Element | null = null
    let generation = 0
    let prior: IntersectionObserverEntry | undefined
    let motion = 0
    return (node: Element | null, entries?: Array<IntersectionObserverEntry>) => {
      const detached = previous && !previous.isConnected ? 1 : 0
      if (!node || node !== previous) {
        prior = undefined
        motion = 0
        if (node) {previous = node; generation++}
      }
      const entry = entries?.find(item => item.target === node)
      if (entry && (!prior || entry.time > prior.time)) {
        const rect = prior?.boundingClientRect
        const box = entry.boundingClientRect
        motion = !rect ? 1 : rect.x !== box.x || rect.y !== box.y || rect.width !== box.width || rect.height !== box.height ? 2 : 3
        prior = entry
      } else if (node && !entries) {
        // A fresh async observation also measures motion wholly inside the viewport.
        boxes.observe(node)
      }
      lastBoxMs[slot] = prior ? Math.round(prior.time - start) : 0
      const inView = !prior ? 0 : prior.intersectionRatio > 0 ? 2 : 1
      return [node ? generation : 0, detached, motion, inView, node?.closest('[inert],[hidden],[aria-hidden="true"],:disabled') ? 1 : 0]
    }
  }
  const sheetState = track(0)
  const buttonState = track(1)
  function sample(event: number, entries?: Array<IntersectionObserverEntry>) {
    if (stopped) {return}
    boxes.disconnect()
    const now = performance.now()
    maxGap = Math.max(maxGap, now - lastTick)
    lastTick = now
    const sheet = document.querySelector('[data-testid="sessions-sheet"]')
    const button = sheet?.querySelector('[data-testid="project-actions"]') ?? null
    const active = document.activeElement
    const focus = !active || active === body ? 0 : button?.contains(active) ? 1 : sheet?.contains(active) ? 2
      : active.closest('[data-testid="sessions-trigger"]') ? 3 : active.closest('[role="dialog"]') ? 4 : 5
    void send([Math.round(now - start), Math.round(maxGap), event, focus,
      ...sheetState(sheet, entries), ...buttonState(button, entries), ...lastBoxMs]).then(keep => { if (!keep) {stop()} }).catch(stop)
  }
  function isControlTarget(target: EventTarget | null): target is Element {
    return !!target && target !== body && 'closest' in target && typeof target.closest === 'function'
  }
  function click({ target }: MouseEvent) {
    if (stopped || !isControlTarget(target)) {return}
    if (target.closest('[data-testid="project-actions"]')) {sample(1)}
    if (target.closest('[role="dialog"] form button[type="button"]')) {
      sample(2)
      frame = requestAnimationFrame(() => sample(3))
    }
  }
  let frame = 0
  const timer = setInterval(() => sample(0), 250)
  function stop() {
    stopped = true
    clearInterval(timer)
    cancelAnimationFrame(frame)
    boxes.disconnect()
    document.removeEventListener('click', click, true)
  }
  window.addEventListener('pagehide', stop, { once: true })
  document.addEventListener('click', click, true)
  sample(0)
}
