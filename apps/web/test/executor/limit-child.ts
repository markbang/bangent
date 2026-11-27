import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { ExecutorError, openExecutor } from '../../server/executor'

const args = JSON.parse(process.argv[2]!) as { data: string; project: string; cpuHard: number; asHard: number }

// Lower this process's own hard limits, as a server started under a stricter limit would have them.
const lowered = Bun.spawnSync(['prlimit', '--pid', String(process.pid), `--cpu=${args.cpuHard}:${args.cpuHard}`, `--as=${args.asHard}:${args.asHard}`])
if (lowered.exitCode !== 0) throw new Error(`prlimit failed: ${lowered.stderr.toString()}`)

const executor = await openExecutor({ dataDir: args.data })
const probe = await executor.probe()
const attempt = async (limits: { cpuSeconds?: number; memoryBytes?: number }) => {
  const marker = join(args.project, `ran-${Object.keys(limits)[0]}`)
  try {
    await executor.start({ argv: ['touch', marker], projectRoot: args.project, cwd: '', limits: { timeoutMs: 0, ...limits } })
    return { ok: true }
  } catch (error) {
    await Bun.sleep(200)
    return { code: (error as ExecutorError).code, message: (error as Error).message, ran: existsSync(marker) }
  }
}
const cpu = await attempt({ cpuSeconds: args.cpuHard * 2 })
const cpuAtHard = await attempt({ cpuSeconds: args.cpuHard })
const memory = await attempt({ memoryBytes: args.asHard * 2 })
const within = await executor.start({ argv: ['cat', '/proc/self/limits'], projectRoot: args.project, cwd: '', limits: { timeoutMs: 0, cpuSeconds: args.cpuHard - 1 } })
await within.exit
await executor.close()
console.log(JSON.stringify({ probe, cpu, cpuAtHard, memory, within: within.info().exit }))
