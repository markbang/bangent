import { openRuntime } from '../../server/runtime'

/**
 * `run`: starts a command that half-writes `a.txt` and sleeps, reports, and waits to be killed.
 * `post` (fresh data directory, so the pre checkpoint is 1): starts a command that rewrites `a.txt` and exits 4, and kills itself during the post checkpoint.
 */
const args = JSON.parse(process.argv[2]!) as { data: string; project: string; mode: 'run' | 'post' }

const runtime = await openRuntime({
  dataDir: args.data,
  workspace: {
    onPoint(point, detail) {
      if (args.mode === 'post' && point === 'checkpoint:file' && detail.seq === 2) process.kill(process.pid, 'SIGKILL')
    },
  },
})
let ready = false
const script = args.mode === 'run' ? 'printf half-written > a.txt; echo ready; sleep 300' : 'printf finished > a.txt; exit 4'
const run = await runtime.start({
  workspace: 'ws',
  projectRoot: args.project,
  spec: { argv: ['sh', '-c', script], cwd: '', limits: { timeoutMs: 0 }, onLine: (_s, line) => (ready ||= line === 'ready') },
})
if (args.mode === 'run') {
  while (!ready) await Bun.sleep(10)
  const info = run.info()
  console.log(JSON.stringify({ id: run.id, executorRunId: info.executorRunId, pid: runtime.executor.get(info.executorRunId!)!.pid, info }))
}
setInterval(() => {}, 1000)
