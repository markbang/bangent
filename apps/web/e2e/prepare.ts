/**
 * The e2e server's world, made before it starts: projects in the workspace root, one with Pi files of its own, and Pi's agent
 * directory with an extension that asks a question and a prompt template.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { e2eAgentDir, e2eRoot, e2eWorkspace } from './owner'

rmSync(e2eRoot, { recursive: true, force: true })
const write = (path: string, content: string) => {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, content)
}
write(join(e2eWorkspace, 'README.md'), '# workspace\n')
write(join(e2eWorkspace, 'app', 'package.json'), '{ "name": "app" }\n')
write(join(e2eWorkspace, 'trusty', '.pi', 'settings.json'), '{}\n')
write(
  join(e2eAgentDir, 'extensions', 'ask.ts'),
  `export default function (pi) {
  pi.registerCommand('ask', { description: 'Ask which colour', handler: async (_args, ctx) => {
    const colour = await ctx.ui.select('Which colour?', ['red', 'blue'])
    ctx.ui.notify('picked ' + colour, 'info')
  } })
  pi.on('session_start', async (_event, ctx) => ctx.ui.setStatus('e2e', 'ask extension loaded'))
}
`,
)
write(join(e2eAgentDir, 'prompts', 'review.md'), '---\ndescription: Review the diff\n---\nReview the current diff. [[echo]]\n')
