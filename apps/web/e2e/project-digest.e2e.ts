import { expect, test } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import tokens from '../../../docs/design/tokens.json' with { type: 'json' }
import { rgb } from './capture'
import { e2eDatabase } from './owner'
import { ownerClient } from './owner-client'

test.use({ locale: 'zh-CN', viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

const schemes = ['light', 'dark'] as const
type Scheme = (typeof schemes)[number]
const transparent = 'rgba(0, 0, 0, 0)'
const pressedColor = (scheme: Scheme) => rgb(tokens.color[scheme].surfacePressed)

function checkPress(colorScheme: Scheme, actual: string) {
  const expected = pressedColor(colorScheme)
  return { colorScheme, expected, actual, matches: actual === expected }
}

test('a digest press rejects transparency, the opposite theme and the old neutral grey', async () => {
  const controls = schemes.flatMap(scheme => {
    const opposite = pressedColor(scheme === 'light' ? 'dark' : 'light')
    const legacy = rgb(scheme === 'light' ? '#E8E8E8' : '#2A2A2A')
    return [transparent, opposite, legacy].map(actual => checkPress(scheme, actual))
  })
  await writeFile(test.info().outputPath('digest-press-controls.json'), JSON.stringify(controls))
  for (const control of controls) {expect(control.matches, JSON.stringify(control)).toBe(false)}
})

test('a project digest opens its source chat on touch and leaves a quiet project alone', async ({ page, baseURL }) => {
  const api = await ownerClient(page.context(), baseURL!)
  const { sessions } = api
  const schedule = async (project: string) => {
    const { id } = await sessions.create({ project })
    const daily = new Date().toISOString().slice(11, 16)
    await sessions.prompt(id, { text: `[[follow_up: {"action":"digest","language":"zh","daily":"${daily}","timeZone":"UTC"}]]` })
    await expect.poll(async () => (await sessions.get(id)).view.dialogs[0]?.method).toBe('confirm')
    const [dialog] = (await sessions.get(id)).view.dialogs
    await sessions.answer(id, dialog.id, { confirmed: true })
    await expect.poll(async () => (await sessions.get(id)).view.resultId).toBeTruthy()
    return id
  }
  const quiet = await schedule((await api.createProject({ name: 'digest-quiet' })).id)
  const project = await api.createProject({ name: 'digest-exhibition' })
  const source = await sessions.create({ project: project.id })
  const reply = '周六十点从西门进场，展柜已到。'
  await sessions.prompt(source.id, { text: `[[echo]] ${reply}` })
  await expect.poll(async () => (await sessions.get(source.id)).view.resultId).toBeTruthy()
  await sessions.rename(source.id, '布展')
  const target = await schedule(project.id)

  const note = page.getByTestId('reply-note')
  const link = note.getByRole('link', { name: '布展', exact: true })
  // Only advance the two confirmed schedules in Playwright's isolated DB. The agent owns both deliveries.
  const db = new DatabaseSync(e2eDatabase)
  try {
    const now = Date.now()
    const trigger = db.prepare('UPDATE follow_ups SET due = ?, ready = ? WHERE session_id IN (?, ?) RETURNING session_id, delivery')
    const plans = trigger.all(now, now, quiet, target)
    expect(plans).toHaveLength(2)
    const { delivery } = plans.find(plan => plan.session_id === quiet)!
    await page.goto(`/s/${target}`)
    await link.waitFor()
    // A lease moves ready, not due. Check silence only after the quiet run has finished.
    const next = db.prepare('SELECT due FROM follow_ups WHERE session_id = ? AND delivery <> ?')
    await expect.poll(() => next.get(quiet, delivery)?.due).toBeGreaterThan(now)
  } finally {
    db.close()
  }

  await expect(note).toContainText(reply)
  await expect(link).toHaveAttribute('href', `/s/${source.id}`)
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  const background = () => link.evaluate(el => getComputedStyle(el).backgroundColor)
  for (const colorScheme of schemes) {
    await page.emulateMedia({ colorScheme })
    await expect(page.locator('html')).toHaveCSS('color-scheme', colorScheme)
    await expect(link).toHaveCSS('-webkit-tap-highlight-color', transparent)
    await expect(link).toHaveCSS('background-color', transparent)
    await link.scrollIntoViewIfNeeded()
    const box = (await link.boundingBox())!
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44)
    const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    const finger = await page.context().newCDPSession(page)
    let pressed
    try {
      await finger.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [center] })
      try {
        await expect(link).toHaveCSS('background-color', pressedColor(colorScheme))
        pressed = checkPress(colorScheme, await background())
        expect(pressed.matches, JSON.stringify(pressed)).toBe(true)
      } finally {
        await finger.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
      }
    } finally {
      await finger.detach()
    }
    await expect(link).toHaveCSS('background-color', transparent)
    const cancelled = await background()
    expect(cancelled).toBe(transparent)
    await expect(page).toHaveURL(`/s/${target}`)
    expect(await overflow()).toBe(0)
    await writeFile(test.info().outputPath(`digest-press-${colorScheme}.json`), JSON.stringify({ pressed, cancelled }))
  }
  await link.tap()
  await expect(page).toHaveURL(`/s/${source.id}`)
  await expect(page.getByTestId('assistant-text')).toHaveText(reply)
  await expect(page.getByTestId('composer-input')).toBeEditable()
  expect(await overflow()).toBe(0)
  await page.getByTestId('composer-input').fill('谁来接货？')
  await page.getByTestId('send-button').tap()
  await expect(page.getByTestId('assistant-text').last()).toContainText('谁来接货？')

  await page.goto(`/s/${quiet}`)
  await expect(page.getByTestId('assistant-text')).toBeVisible()
  await expect(note).toHaveCount(0)
})
