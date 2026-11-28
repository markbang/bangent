import { join } from 'node:path'
import { openRuntime } from '../../server/runtime'
import { startPiHost, type PiProvider } from '../../server/pi'

/** A server stand-in: opens the runtime, starts Pi as the agent host, streams a slow prompt, reports after five deltas and waits to be killed. */
const args = JSON.parse(process.argv[2]!) as { data: string; project: string; provider: PiProvider }

const runtime = await openRuntime({ dataDir: args.data })
const host = await startPiHost({ runtime, workspace: 'ws', projectRoot: args.project, holder: 'chat', agentDir: join(args.data, 'agent'), stateDir: join(args.data, 'pi'), provider: args.provider })
let deltas = 0
for await (const event of host.rpc.prompt('Stream a long answer. [[slow]]')) {
  if (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta' && ++deltas === 5) break
}
const info = host.run.info()
console.log(JSON.stringify({ id: host.run.id, executorRunId: info.executorRunId, pid: runtime.executor.get(info.executorRunId!)!.pid, deltas, info }))
setInterval(() => {}, 1000)
