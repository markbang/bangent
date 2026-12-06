import { env, file, sleep, write } from 'bun'

export default function (pi) {
  pi.on('tool_call', async (event, ctx) => {
    if (event.toolName !== 'bash') {return}
    const command = event.input.command
    const scenario = typeof command === 'string' && /^qa-(running|completed|waiting|lost)$/.exec(command)?.[1]
    if (!scenario) {return}
    if (scenario === 'waiting') {
      const confirmed = await ctx.ui.confirm('Review the QA task', 'Publish the test result?')
      return { block: true, reason: confirmed ? 'QA confirmation accepted' : 'QA confirmation declined' }
    }
    const gate = `${env.R11_QA_GATE_DIR}/${scenario}`
    await write(`${gate}.entered`, '')
    // Pause the real tool call without executing the placeholder command.
    while (!(await file(gate).exists())) {await sleep(100)}
    return { block: true, reason: `QA result ${scenario}` }
  })
}
