import { expect, test } from '@playwright/test'
import { DatabaseSync } from 'node:sqlite'
import { e2eDatabase } from './owner'
import { ownerClient } from './owner-client'

test.use({ locale: 'zh-CN', viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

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
  await expect(link).toHaveCSS('-webkit-tap-highlight-color', 'rgba(0, 0, 0, 0)')
  await link.scrollIntoViewIfNeeded()
  const box = (await link.boundingBox())!
  expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44)
  const finger = await page.context().newCDPSession(page)
  const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  await finger.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [center] })
  await expect(link).toHaveCSS('background-color', /^rgb\((\d+), \1, \1\)$/)
  await finger.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
  await finger.detach()
  await expect(link).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(page).toHaveURL(`/s/${target}`)
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(await overflow()).toBe(0)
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
