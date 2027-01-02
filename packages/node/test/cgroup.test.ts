import { expect, test } from 'bun:test'
import { linuxResources, quotaPercent } from '../src/cgroup'

const host = { cores: 8, total: 32 * 1024 ** 3 }
const unified = '1 0 0:1 / /sys/fs/cgroup ro - cgroup2 cgroup rw'
function sample(files: Record<string, string>) {
  return linuxResources(host, async path => files[path])
}

test('a namespaced host executor measures its 2 CPU / 4 GiB budget, not the 8 CPU / 32 GiB host', async () => {
  const files = {
    '/proc/self/mountinfo': unified, '/proc/self/cgroup': '0::/', '/proc/self/status': 'Cpus_allowed_list:\t0-7',
    '/sys/fs/cgroup/cpu.max': '200000 100000', '/sys/fs/cgroup/cpu.stat': 'usage_usec 1000000',
    '/sys/fs/cgroup/memory.max': '4294967296', '/sys/fs/cgroup/memory.current': '314572800',
    '/sys/fs/cgroup/memory.stat': 'anon 1\ninactive_file 104857600',
  }
  const before = await sample(files)
  expect(before).toMatchObject({ cores: 2, memory: { total: 4 * 1024 ** 3, used: 200 * 1024 ** 2 } })
  files['/sys/fs/cgroup/cpu.stat'] = 'usage_usec 3000000'
  const after = await sample(files)
  expect(quotaPercent(before.cpu!, after.cpu!, 2000)).toBe(50)
  expect(quotaPercent(after.cpu!, before.cpu!, 2000)).toBeUndefined()
  expect(quotaPercent(before.cpu!, after.cpu!, 200)).toBe(100)
})

test('limits can be inherited from a visible ancestor; affinity can further restrict CPU', async () => {
  const files = {
    '/proc/self/mountinfo': unified, '/proc/self/cgroup': '0::/container/service', '/proc/self/status': 'Cpus_allowed_list:\t0-1,5',
    '/sys/fs/cgroup/container/service/cpu.max': 'max 100000', '/sys/fs/cgroup/container/service/memory.max': 'max',
    '/sys/fs/cgroup/container/cpu.max': '150000 100000', '/sys/fs/cgroup/container/cpu.stat': 'usage_usec 100',
    '/sys/fs/cgroup/container/memory.max': '4096', '/sys/fs/cgroup/container/memory.current': '2048',
  }
  expect(await sample(files)).toMatchObject({ cores: 1.5, cpu: { micros: 100 }, memory: { total: 4096, used: 2048 } })
  files['/sys/fs/cgroup/container/cpu.max'] = '400000 100000'
  expect((await sample(files)).cores).toBe(3)
})

test('v1 split controllers, submounts and fractional quota; unlimited memory retains host accounting', async () => {
  const files = {
    '/proc/self/mountinfo': '1 0 0:1 /pod /cpu rw - cgroup cgroup rw,cpu,cpuacct\n2 0 0:2 /pod /mem rw - cgroup cgroup rw,memory',
    '/proc/self/cgroup': '2:cpu,cpuacct:/pod\n3:memory:/pod',
    '/cpu/cpu.cfs_quota_us': '50000', '/cpu/cpu.cfs_period_us': '100000', '/cpu/cpuacct.usage': '1000000',
    '/mem/memory.limit_in_bytes': '4096', '/mem/memory.usage_in_bytes': '3000', '/mem/memory.stat': 'total_inactive_file 1000',
  }
  expect(await sample(files)).toMatchObject({ cores: 0.5, cpu: { micros: 1000 }, memory: { total: 4096, used: 2000 } })
  files['/mem/memory.limit_in_bytes'] = '9223372036854771712'
  expect((await sample(files)).memory).toBeUndefined()
  expect((await sample({})).cores).toBe(8)
})
