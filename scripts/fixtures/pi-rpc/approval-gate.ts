import { isToolCallEventType } from '@earendil-works/pi-coding-agent';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

export default function (pi: ExtensionAPI) {
  pi.on('tool_call', async (event, ctx) => {
    if (!isToolCallEventType('bash', event)) {return}
    const ok = await ctx.ui.confirm('Run command?', event.input.command)
    if (!ok) {return { block: true, reason: 'Denied by host' }}
  })
}
