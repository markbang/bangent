// These limits apply to the node process itself, independently of its job executor.
type Read = (path: string) => Promise<string | undefined>
type Counter = { path: string; micros: number; cores: number }
type Resources = { cores: number; cpu?: Counter; memory?: { total: number; used: number } }
const readFile: Read = path => Bun.file(path).text().catch(() => undefined)

// Leaf first, stopping at the mount root. In a private cgroup namespace the
// membership path may already be relative to the mounted subtree.
function controllers(mounts: string, membership: string) {
  const groups = new Map<string, Array<string>>()
  for (const line of mounts.split('\n')) {
    const [mount, fs] = line.split(' - ')
    if (!fs?.startsWith('cgroup')) { continue }
    const [kind, , options] = fs.split(' ')
    const [, , , root, point] = mount.split(' ')
    for (const entry of membership.split('\n')) {
      const match = /^\d+:([^:]*):(\/.*)$/.exec(entry)
      if (!match) { continue }
      const [, names, path] = match
      if (names ? kind !== 'cgroup' || !options.split(',').includes(names.split(',')[0]) : kind !== 'cgroup2') { continue }
      const relative = path === root ? '' : path.startsWith(`${root}/`) ? path.slice(root.length) : path
      const parts = relative.split('/').filter(Boolean)
      if (parts.includes('..')) { continue }
      const dirs = [point]
      for (const part of parts) { dirs.unshift(`${dirs[0]}/${part}`) }
      for (const name of names.split(',')) {groups.set(name, dirs)}
    }
  }
  return groups
}

function affinity(status: string) {
  // Cpus_allowed_list already intersects the cpuset with sched_setaffinity.
  const list = /^Cpus_allowed_list:\s*([\d,-]+)/m.exec(status)?.[1]
  return list?.split(',').reduce((sum, range) => {
    const [start, end = start] = range.split('-').map(Number)
    return sum + end - start + 1
  }, 0)
}

function stat(text: string | undefined, key: string) {
  const row = text?.split('\n').find(line => line.startsWith(`${key} `))
  return Number(row?.slice(key.length + 1))
}

export async function linuxResources(host: { cores: number; total: number }, read: Read = readFile): Promise<Resources> {
  const [mounts, membership, status] = await Promise.all(['/proc/self/mountinfo', '/proc/self/cgroup', '/proc/self/status'].map(read))
  const groups = controllers(mounts ?? '', membership ?? '')
  const unified = groups.get('') ?? []
  const cpu = groups.get('cpu') ?? unified
  const memory = groups.get('memory') ?? unified
  const result: Resources = { cores: Math.min(host.cores, affinity(status ?? '') || host.cores) }

  // Measure pressure at the boundary enforcing the tightest visible limit,
  // including siblings that compete for that same budget.
  let total = host.total
  let limited: string | undefined
  for (const dir of memory) {
    const value = Number(await read(`${dir}/${memory === unified ? 'memory.max' : 'memory.limit_in_bytes'}`))
    if (Number.isSafeInteger(value) && value > 0 && value <= total && (!limited || value < total)) {
      total = value
      limited = dir
    }
  }
  if (limited) {
    const usage = Number(await read(`${limited}/${memory === unified ? 'memory.current' : 'memory.usage_in_bytes'}`))
    const inactive = stat(await read(`${limited}/memory.stat`), memory === unified ? 'inactive_file' : 'total_inactive_file')
    if (Number.isSafeInteger(usage) && usage >= 0) {
      const cache = inactive >= 0 && inactive <= usage ? inactive : 0
      result.memory = { total, used: Math.min(total, usage - cache) }
    }
  }

  let quota = Infinity
  let boundary = 0
  for (const [index, dir] of cpu.entries()) {
    const pair = cpu === unified ? (await read(`${dir}/cpu.max`))?.trim().split(/\s+/)
      : await Promise.all([read(`${dir}/cpu.cfs_quota_us`), read(`${dir}/cpu.cfs_period_us`)])
    if (!pair) {continue}
    const [amount, period] = pair.map(Number)
    if (amount > 0 && period > 0 && amount / period < quota) {
      quota = amount / period
      boundary = index
    }
  }
  result.cores = Math.min(result.cores, quota)
  if (quota !== Infinity || limited || result.cores < host.cores) {
    const dir = groups.get('cpuacct')?.[boundary] ?? cpu[boundary]
    if (dir) {
      const micros = groups.has('cpuacct') ? Number(await read(`${dir}/cpuacct.usage`)) / 1000
        : stat(await read(`${dir}/cpu.stat`), 'usage_usec')
      if (Number.isFinite(micros) && micros >= 0) {result.cpu = { path: dir, micros, cores: result.cores }}
    }
  }
  return result
}

export function quotaPercent(before: Counter, after: Counter, elapsedMs: number) {
  if (before.path !== after.path || before.cores !== after.cores || before.micros > after.micros || elapsedMs <= 0) {return}
  return Math.min(100, (after.micros - before.micros) / (elapsedMs * 1000 * after.cores) * 100)
}
