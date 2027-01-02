import { cpus, freemem, totalmem } from 'node:os'
import { join } from 'node:path'
import type { Metrics, TaskUsage } from '../../relay/src/wire'

function cpuTime() {
  let idle = 0
  let total = 0
  for (const { times } of cpus()) {
    idle += times.idle
    total += times.user + times.nice + times.sys + times.irq + times.idle
  }
  return { idle, total }
}

async function output(args: Array<string>) {
  const proc = Bun.spawn(args, { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore', timeout: 3500 })
  const [code, text] = await Promise.all([proc.exited, new Response(proc.stdout).text()])
  if (code !== 0) { throw new Error('No statistics') }
  return text.trim()
}

// On macOS ps reports cumulative CPU time down to hundredths of a second.
// Linux ps rounds to whole seconds, so use the group's ticks from procfs instead.
let ticks: number | undefined
async function processSeconds(pid: string, time: string) {
  if (process.platform === 'linux') {
    const stat = await Bun.file(`/proc/${pid}/stat`).text()
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
    return (Number(fields[11]) + Number(fields[12]) + Number(fields[13]) + Number(fields[14])) / Number(ticks)
  }
  return time.split(':').reduce((value, part) => value * 60 + Number(part), 0)
}

async function groupUsage(groups: Set<number>) {
  if (process.platform === 'linux') { ticks ??= Number(await output(['getconf', 'CLK_TCK'])) }
  const rows = await output(['ps', '-axo', 'pid=,pgid=,rss=,time='])
  const result = new Map<number, { seconds: number; used: number }>()
  for (const line of rows.split('\n')) {
    const [pid, group, rss, time] = line.trim().split(/\s+/)
    const id = Number(group)
    if (!groups.has(id)) { continue }
    const seconds = await processSeconds(pid, time).catch(() => undefined)
    if (seconds === undefined) { continue } // Process exited since ps.
    const current = result.get(id) ?? { seconds: 0, used: 0 }
    current.seconds += seconds
    current.used += Number(rss) * 1024
    result.set(id, current)
  }
  return result
}

async function containers(names: Array<string>) {
  const rows = await output(['docker', 'stats', '--no-stream', '--format', '{{.Name}} {{.CPUPerc}} {{.MemUsage}}', ...names])
  const result = new Map<string, TaskUsage>()
  for (const line of rows.split('\n')) {
    const match = /^(\S+) ([\d.]+)% ([\d.]+)([KMGT]?i?B) /.exec(line)
    if (!match) { continue }
    const unit = ['B', 'KiB', 'MiB', 'GiB', 'TiB'].indexOf(match[4])
    if (unit >= 0) { result.set(match[1], { cpu: Number(match[2]), used: Math.round(Number(match[3]) * 1024 ** unit) }) }
  }
  return result
}

export type Monitored = { jobId: string; name: string; dir: string }
export class Monitor {
  private previous?: ReturnType<typeof cpuTime>
  private groups = new Map<string, { at: number; seconds: number }>()

  async sample(tasks: Array<Monitored>, docker: boolean): Promise<Metrics | undefined> {
    const current = cpuTime()
    const previous = this.previous
    this.previous = current
    const cpu = previous && current.total > previous.total ? 100 * (1 - (current.idle - previous.idle) / (current.total - previous.total)) : undefined
    const total = totalmem()
    const usageByJob: Metrics['tasks'] = []
    if (!tasks.length) {
      this.groups.clear()
      if (cpu !== undefined) { return { cpu: Math.round(cpu * 10) / 10, total, used: total - freemem(), tasks: [] } }
      return
    }
    try {
      if (docker) {
        if (cpu === undefined) { return }
        const stats = await containers(tasks.map(task => task.name))
        for (const task of tasks) {
          const usage = stats.get(task.name)
          if (usage) { usageByJob.push({ jobId: task.jobId, ...usage }) }
        }
      } else {
        const ids = await Promise.all(tasks.map(async task => Number(await Bun.file(join(task.dir, 'pgid')).text().catch(() => ''))))
        const at = performance.now()
        const stats = await groupUsage(new Set(ids.filter(id => id > 0)))
        const previousGroups = this.groups
        this.groups = new Map()
        for (const [index, task] of tasks.entries()) {
          const usage = stats.get(ids[index])
          if (!usage) { continue }
          this.groups.set(task.name, { at, seconds: usage.seconds })
          const prior = previousGroups.get(task.name)
          if (!prior || usage.seconds < prior.seconds) { continue }
          const cpu = Math.round((usage.seconds - prior.seconds) * 1_000_000 / (at - prior.at)) / 10
          usageByJob.push({ jobId: task.jobId, cpu, used: usage.used })
        }
      }
    } catch { /* Optional accounting must never prevent command execution. */ }
    if (cpu !== undefined) { return { cpu: Math.round(cpu * 10) / 10, total, used: total - freemem(), tasks: usageByJob } }
  }
}
