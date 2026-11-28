import { join } from 'node:path'
import { PiSessionStore, startPiSession, type PiProvider } from '../../server/pi'
import { askApproval, openRuntime } from '../../server/runtime'

/** A server stand-in: Pi asks to run a writing command, the bridge holds it for approval, this reports and waits to be killed without answering. */
const args = JSON.parse(process.argv[2]!) as { data: string; project: string; db: string; chat: string; provider: PiProvider }

const runtime = await openRuntime({ dataDir: args.data, bridge: { approval: askApproval, onAudit: () => {} } })
const store = new PiSessionStore({ path: args.db })
const { host, state } = await startPiSession(store, args.chat, { runtime, workspace: 'ws', projectRoot: args.project, holder: args.chat, agentDir: join(args.data, 'agent'), stateDir: join(args.data, 'pi'), provider: args.provider })
for await (const event of host.rpc.prompt('Write it. [[argv: ["sh","-c","printf crash > crash.txt"]]]')) {
  if (event.type !== 'extension_ui_request' || !event.approval) continue
  const info = host.run.info()
  console.log(
    JSON.stringify({
      id: host.run.id,
      piSessionId: state.sessionId,
      pid: runtime.executor.get(info.executorRunId!)!.pid,
      requestId: event.id,
      approval: event.approval,
      pending: host.run.bridge!.pending(),
      socketPath: host.run.bridge!.socketPath,
      token: host.run.bridge!.token,
      info,
    }),
  )
  break
}
setInterval(() => {}, 1000)
