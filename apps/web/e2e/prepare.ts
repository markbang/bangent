/**
 * The e2e server's world, made before it starts: projects in the workspace root, one with Pi files of its own, and Pi's agent
 * directory with an extension that asks a question, an extension that adds models nobody calls, and a prompt template.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { e2eAgentDir, e2eRoot, e2eWorkspace } from './owner'
import { openUIFixtureExtension } from './openui-fixtures'

rmSync(e2eRoot, { recursive: true, force: true })
mkdirSync(join(e2eRoot, 'home'), { recursive: true })
const write = (path: string, content: string) => {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, content)
}
write(join(e2eWorkspace, 'app', 'README.md'), '# app\n')
write(join(e2eWorkspace, 'app', 'package.json'), '{ "name": "app" }\n')
write(join(e2eWorkspace, 'trusty', '.pi', 'settings.json'), '{}\n')
write(join(e2eAgentDir, 'extensions', 'openui-fixtures.ts'), openUIFixtureExtension(join(e2eRoot, 'next-reply.json')))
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
write(
  join(e2eAgentDir, 'extensions', 'lab-models.ts'),
  `export default function (pi) {
  const model = (id, name, contextWindow) => ({ id, name, reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow, maxTokens: 4096 })
  pi.registerProvider('lab', {
    baseUrl: 'http://127.0.0.1:9/v1',
    apiKey: 'lab-not-a-secret',
    api: 'openai-completions',
    models: [model('editor-v1', 'Editor One', 96000), model('gpt-6.2-astra', 'gpt-6.2-astra', 400000)],
  })
}
`,
)
write(join(e2eAgentDir, 'prompts', 'review.md'), '---\ndescription: Review the diff\n---\nReview the current diff. [[echo]]\n')
