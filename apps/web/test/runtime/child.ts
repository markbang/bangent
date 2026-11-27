import { openRuntime } from '../../server/runtime'

/**
 * `run`: starts a command that half-writes `a.txt` and sleeps, reports, and waits to be killed.
 * `post` (fresh data directory, so the pre checkpoint is 1): starts a command that rewrites `a.txt` and exits 4, and kills itself during the post checkpoint.
 * `agent`: starts an agent-host run holding the lease, then a nested command that half-writes `a.txt` and sleeps; reports, and waits to be killed.
 * `bridge-limits`: lowers this process's hard CPU and address-space limits to `cpuHard`/`asHard`, as a server started under them would have,
 * sends each of `requests` to an agent-host run's tool bridge with allow-all approval, reports the replies and exits.
 */
const args = JSON.parse(process.argv[2]!) as {
  data: string
  project: string
  mode: 'run' | 'post' | 'agent' | 'bridge-limits'
  cpuHard?: number
  asHard?: number
  requests?: unknown[]
}

if (args.mode === 'bridge-limits') {
  const lowered = Bun.spawnSync(['prlimit', '--pid', String(process.pid), `--cpu=${args.cpuHard}:${args.cpuHard}`, `--as=${args.asHard}:${args.asHard}`])
  if (lowered.exitCode !== 0) throw new Error(`prlimit failed: ${lowered.stderr.toString()}`)
}

const runtime = await openRuntime({
  dataDir: args.data,
  ...(args.mode === 'bridge-limits' && { bridge: { approval: () => ({ decision: 'allow' as const }), onAudit: () => {} } }),
  workspace: {
    onPoint(point, detail) {
      if (args.mode === 'post' && point === 'checkpoint:file' && detail.seq === 2) process.kill(process.pid, 'SIGKILL')
    },
  },
})
let ready = false
const onLine = (_s: string, line: string) => (ready ||= line === 'ready')
const pid = (id: string) => runtime.executor.get(runtime.get(id)!.executorRunId!)!.pid

if (args.mode === 'agent') {
  const agent = await runtime.start({
    workspace: 'ws',
    projectRoot: args.project,
    holder: 'pi',
    mode: 'agent-host',
    spec: { argv: ['sh', '-c', 'exec cat'], cwd: '', stdin: 'pipe', limits: { timeoutMs: 0 } },
  })
  const nested = await runtime.start({
    workspace: 'ws',
    projectRoot: args.project,
    holder: 'pi',
    parentRunId: agent.id,
    spec: { argv: ['sh', '-c', 'printf half-written > a.txt; echo ready; sleep 300'], cwd: '', limits: { timeoutMs: 0 }, onLine },
  })
  while (!ready) await Bun.sleep(10)
  console.log(JSON.stringify({ agent: agent.info(), nested: nested.info(), pids: [pid(agent.id), pid(nested.id)], lease: runtime.lease('ws'), socketPath: agent.bridge!.socketPath }))
} else if (args.mode === 'bridge-limits') {
  const agent = await runtime.start({ workspace: 'ws', projectRoot: args.project, holder: 'pi', mode: 'agent-host', spec: { argv: ['sh', '-c', 'exec cat'], cwd: '', stdin: 'pipe', limits: { timeoutMs: 0 } } })
  const { socketPath, token } = agent.bridge!
  const replies = []
  for (const body of args.requests!) {
    const response = await fetch('http://bridge/tools', { unix: socketPath, method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) })
    replies.push({ status: response.status, body: await response.json() })
  }
  agent.stdin!.end()
  await agent.exit
  await runtime.close()
  console.log(JSON.stringify({ replies }))
  process.exit(0)
} else {
  const script = args.mode === 'run' ? 'printf half-written > a.txt; echo ready; sleep 300' : 'printf finished > a.txt; exit 4'
  const run = await runtime.start({ workspace: 'ws', projectRoot: args.project, spec: { argv: ['sh', '-c', script], cwd: '', limits: { timeoutMs: 0 }, onLine } })
  if (args.mode === 'run') {
    while (!ready) await Bun.sleep(10)
    const info = run.info()
    console.log(JSON.stringify({ id: run.id, executorRunId: info.executorRunId, pid: pid(run.id), info }))
  }
}
setInterval(() => {}, 1000)
