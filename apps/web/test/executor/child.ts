import { readdirSync, readFileSync } from 'node:fs'
import { openExecutor } from '../../server/executor'

const args = JSON.parse(process.argv[2]!) as { data: string; project: string; killWatchdog?: boolean }

const executor = await openExecutor({ dataDir: args.data })
let grandchild = 0
const run = await executor.start({
  argv: ['sh', '-c', 'sleep 300 & echo $!; wait'],
  projectRoot: args.project,
  cwd: '',
  limits: { timeoutMs: 0 },
  onLine: (stream, line) => {
    if (stream === 'stdout') grandchild = Number(line)
  },
})
while (!grandchild) await Bun.sleep(10)

let watchdog = 0
if (args.killWatchdog) {
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue
    try {
      const raw = readFileSync(`/proc/${name}/stat`, 'utf8')
      const ppid = Number(raw.slice(raw.lastIndexOf(')') + 2).split(' ')[1])
      if (ppid === process.pid && readFileSync(`/proc/${name}/cmdline`, 'utf8').includes('bangent-executor-watchdog')) watchdog = Number(name)
    } catch {}
  }
  process.kill(watchdog, 'SIGKILL')
  while (readdirSync('/proc').includes(String(watchdog)) && !readFileSync(`/proc/${watchdog}/stat`, 'utf8').includes(') Z')) await Bun.sleep(10)
}

console.log(JSON.stringify({ id: run.id, pid: run.pid, grandchild, watchdog }))
setInterval(() => {}, 1000)
