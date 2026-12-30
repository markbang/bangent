import { setupOwner } from './driver'
import { withGuard } from './guard'
import { join } from 'node:path'
import { Rejected, requireThat } from './text'

const dir = process.env.LIVE_EVIDENCE
requireThat(import.meta.main && dir === join(process.cwd(), 'evidence'), 'offline-driver')
let stage = 'launch', submissions = 0
try {
  await withGuard(async ({ context, newPage, baseURL, check }) => {
    stage = 'login'
    await setupOwner(context.request)
    stage = 'navigation'
    context.on('request', request => {
      if (request.method() === 'POST' && /\/(sessions|prompt|bash)$/.test(new URL(request.url()).pathname)) {submissions++}
    })
    const page = await newPage()
    requireThat((await page.goto(baseURL))?.ok() === true, 'page-status')
    stage = 'composer'
    await page.locator('main[aria-busy="false"]').waitFor()
    const input = page.getByTestId('composer-input')
    await input.click()
    requireThat(await input.isEditable() && await input.inputValue() === '' && await input.evaluate(node => node === document.activeElement), 'composer-unavailable')
    check()
    stage = 'close'
  }, { locale: 'zh-CN' })
  requireThat(submissions === 0, 'submission')
  stage = 'ready'
} catch (error) {
  stage = error instanceof Error && /^guard:[a-z-]+$/.test(error.message) ? error.message : Rejected.reason(error, stage)
  process.exitCode = 1
}
await Bun.write(join(dir, 'stage'), stage)
