import { expect } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { join } from 'node:path'
import tokens from '../../../docs/design/tokens.json' with { type: 'json' }

export const rgb = (hex: string) => `rgb(${[1, 3, 5].map(at => Number.parseInt(hex.slice(at, at + 2), 16)).join(', ')})`

export async function expectChatSurface(page: Page, mode: 'light' | 'dark') {
  const colors = tokens.color[mode]
  await expect(page.getByTestId('composer')).toHaveCSS('background-color', rgb(colors.surface))
  if (page.viewportSize()?.width === 1440) {
    await expect(page.getByTestId('session-search')).toHaveCSS('background-color', rgb(colors.surface2))
  }
}

export async function expectPresented(target: Locator) {
  await expect(target).toBeInViewport({ ratio: 1 })
  await expect.poll(() => target.evaluate(async el => {
    const before = el.getBoundingClientRect()
    await new Promise<void>(resolve => {requestAnimationFrame(() => resolve())})
    const { x, y, width, height } = el.getBoundingClientRect()
    return x === before.x && y === before.y && width === before.width && height === before.height &&
      [y + 2, y + height / 2, y + height - 2].every(at => el.contains(document.elementFromPoint(x + width / 2, at)))
  }), { message: `Stable and unobscured: ${target}` }).toBe(true)
}

export async function capture(page: Page, name: string, region?: Locator | 'full') {
  const dir = process.env.CHAT_UI_SCREENSHOT_DIR
  if (!dir) {return}
  const path = join(dir, `${name}.png`)
  if (region && region !== 'full') {await region.screenshot({ path })}
  else {await page.screenshot({ path, fullPage: region === 'full' })}
}
