import type { Locator } from '@playwright/test'
import { parseViewProgram } from '../../packages/protocol/src/view-program'
import type { CodeIntent } from './browser-actions'
import { program } from './browser-events'
import { object, requireThat } from './text'

const openui = /open[\s_-]*ui/i
export const wantsSource = (intent: unknown, prompt: string) => intent === 'openui-code' || (intent === 'code' && openui.test(prompt))

type Block = { language: string; text: string; visible: boolean; copyable: boolean }
type Reading = { widgets: number; prose: number; blocks: Array<Block> }

function compile(text: string) {
  const view = parseViewProgram(text, 'rich')
  requireThat(view !== null, 'source-compile')
  return { chars: text.length, sha256: Bun.SHA256.hash(text, 'hex'), compile: view.capability, fields: view.fields.length }
}

export async function checkSource(reply: string, reading: Reading, copy: (index: number, text: string) => Promise<boolean>, intent: CodeIntent = 'code') {
  requireThat(!reading.widgets, 'unexpected-widget')
  requireThat(reading.prose > 0, 'source-explanation')
  // Explicit evaluation always takes block zero. Only legacy code tasks can skip unrelated fences.
  const index = reading.blocks.findIndex(({ language, text }) => intent === 'openui-code' || openui.test(language) ||
    /^(?:plain(?:text)?|text|txt)?$/i.test(language) || /^\s*root\s*=/im.test(text) || program.test(text))
  requireThat(index >= 0, 'source-missing')
  const { text, visible, copyable } = reading.blocks[index]
  const offset = reply.indexOf(text)
  requireThat(visible && !!text && offset >= 0, 'source-display')
  requireThat(copyable && await copy(index, text), 'source-copy')
  return { index, offset, ...compile(text) }
}

export function verifySource(reply: string, answer: unknown, history: unknown, intent: CodeIntent) {
  requireThat(object(answer) && object(history) && object(answer.source) && Bun.deepEquals(answer.source, history.source), 'source-history')
  const { index, offset, chars } = answer.source
  requireThat(typeof index === 'number' && typeof offset === 'number' && typeof chars === 'number' &&
    [index, offset, chars].every(n => Number.isSafeInteger(n) && n >= 0) && offset + chars <= reply.length, 'source-range')
  requireThat(intent !== 'openui-code' || index === 0, 'source-order')
  requireThat(Bun.deepEquals(answer.source, { index, offset, ...compile(reply.slice(offset, offset + chars)) }), 'source-proof')
}

// Observe the native write and its settlement without reading the system clipboard or granting permissions.
async function copyMatches(button: Locator, expected: string) {
  const observation = await button.evaluateHandle((_, text) => {
    const clipboard = navigator.clipboard
    if (Object.hasOwn(clipboard, 'writeText')) {throw new Error('source-copy')}
    const write = clipboard.writeText.bind(clipboard)
    let writes = 0, receipt: Promise<boolean> | undefined
    clipboard.writeText = value => {
      writes++
      const sent = write(value)
      receipt = sent.then(() => value === text, () => false)
      return sent
    }
    return () => Reflect.deleteProperty(clipboard, 'writeText') && writes === 1 && receipt
  }, expected)
  let matched
  try {await button.click()} finally {
    matched = await observation.evaluate(read => read())
    await observation.dispose()
  }
  return matched === true
}

export async function readSource(answer: Locator, reply: string, intent: CodeIntent) {
  const reading = await answer.evaluate(node => {
    const visibility = { opacityProperty: true, visibilityProperty: true }
    const painted = (el: Element) => el.checkVisibility(visibility) && !!el.getClientRects().length
    const blocks = [...node.querySelectorAll('[data-testid=code-block]')].map(block => {
      const code = block.querySelector<HTMLElement>('pre code')
      const buttons = block.querySelectorAll('button[data-testid=code-copy]')
      const text = code?.textContent ?? ''
      return { language: block.getAttribute('data-language') ?? '', text,
        visible: !!code && painted(code) && code.innerText === text,
        copyable: buttons.length === 1 && painted(buttons[0]) && !buttons[0].closest(':disabled,[aria-disabled=true],[inert]') }
    })
    const walk = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
    let prose = 0
    for (let part = walk.nextNode(); part; part = walk.nextNode()) {
      const parent = part.parentElement
      if (parent && !parent.closest('[data-testid=code-block],[data-testid=diff-block],code,pre,button,[aria-hidden=true]') && painted(parent)) {
        prose += part.textContent?.match(/\p{L}/gu)?.length ?? 0
      }
    }
    return { blocks, prose, widgets: document.querySelectorAll('[data-testid=openui]').length }
  })
  return checkSource(reply, reading, (index, text) => copyMatches(answer.getByTestId('code-block').nth(index).getByTestId('code-copy'), text), intent)
}
