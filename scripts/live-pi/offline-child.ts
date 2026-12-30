import { existsSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { requireThat } from './text'

// The same three child launches as a live case, with this inert entry instead of a product or browser.
if (import.meta.main) {
  const workspace = process.env.BANGENT_WORKSPACE_ROOT
  const stop = existsSync('on-stop')
  function transient() {
    requireThat(!!workspace, 'workspace')
    const html = join(workspace, 'transient.html')
    writeFileSync(html, '')
    unlinkSync(html)
  }
  if (existsSync('immediate')) {transient()}
  if (stop) {
    process.once('SIGTERM', () => {transient(); process.exit(0)})
    setInterval(() => {}, 60_000)
  }
  if (process.env.LIVE_EVIDENCE) {
    const { counts } = await import('./driver')
    requireThat((await counts()).sdkCalls === 0, 'unexpected-call')
  }
  writeFileSync('names.json', JSON.stringify(Object.keys(process.env).sort()))
  if (stop) {await fetch('http://localhost/ready', { unix: join(process.cwd(), '../ready.sock') })}
}
