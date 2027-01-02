import { cpus, freemem, totalmem } from 'node:os'
import { join } from 'node:path'
import { linuxResources, quotaPercent } from './cgroup'
import type { Metrics, TaskUsage } from '../../relay/src/wire'

async function resources() {
  let idle = 0
  let total = 0
  const processors = cpus()
  for (const { times } of processors) {
    idle += times.idle
    total += times.user + times.nice + times.sys + times.irq + times.idle
  }
  const host = { cores: processors.length || 1, total: totalmem() }
  const linux = process.platform === 'linux' ? await linuxResources(host) : undefined
  return {
    idle, total, at: performance.now(), counter: linux?.cpu, cores: linux?.cores ?? host.cores,
    memory: linux?.memory ?? { total: host.total, used: host.total - freemem() },
  }
}

function percent(previous: Awaited<ReturnType<typeof resources>>, current: typeof previous) {
  if (current.counter || previous.counter) {
    if (current.counter && previous.counter) { return quotaPercent(previous.counter, current.counter, current.at - previous.at) }
    return
  }
  if (current.total > previous.total) {
    return 100 * (1 - (current.idle - previous.idle) / (current.total - previous.total))
  }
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
  private previous?: Awaited<ReturnType<typeof resources>>
  private groups = new Map<string, { at: number; seconds: number }>()

  async sample(tasks: Array<Monitored>, docker: boolean): Promise<(Metrics & { cores: number }) | undefined> {
    const current = await resources()
    const previous = this.previous
    this.previous = current
    const cpu = previous && percent(previous, current)
    const usageByJob: Metrics['tasks'] = []
    try {
      if (!tasks.length) {
        this.groups.clear()
      } else if (docker) {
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
    if (cpu !== undefined) { return { cpu: Math.round(cpu * 10) / 10, cores: current.cores, ...current.memory, tasks: usageByJob } }
  }
}
