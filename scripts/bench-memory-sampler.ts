import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defaultMemorySampleMs, type Limits, openExecutor } from '../packages/server/src/executor'

/**
 * Server-process CPU spent while one run is live, with and without the memory sampler, at the default interval.
 * Usage: bun scripts/bench-memory-sampler.ts [longSeconds=60]
 */
const longSeconds = Number(process.argv[2] ?? 60)
const base = mkdtempSync(join(tmpdir(), 'bangent-bench-mem-'))
const executor = await openExecutor({ dataDir: join(base, 'data') })
const limited: Partial<Limits> = { memoryBytes: 256 * 1024 * 1024 }

async function measure(name: string, argv: string[], extra: Partial<Limits>) {
  const cpu = process.cpuUsage()
  const run = await executor.start({ argv, projectRoot: base, cwd: '', limits: { timeoutMs: 0, ...extra } })
  const exit = await run.exit
  const used = process.cpuUsage(cpu)
  const info = run.info()
  const elapsedMs = info.endedAt! - info.startedAt
  const cpuMs = (used.user + used.system) / 1000
  const samples = info.memory?.samples ?? 0
  await Bun.sleep(600)
  return {
    name,
    sampled: info.memory !== null,
    exit,
    elapsedMs,
    cpuMs: +cpuMs.toFixed(1),
    cpuPercentOfCore: +((cpuMs / elapsedMs) * 100).toFixed(2),
    samples,
    samplesPerSecond: +(samples / (elapsedMs / 1000)).toFixed(2),
    samplesAfterEnd: (run.info().memory?.samples ?? 0) - samples,
  }
}

const results = []
for (const [name, argv] of [
  ['short', ['sleep', '1']],
  ['long', ['sleep', String(longSeconds)]],
] as const) {
  results.push(await measure(name, [...argv], {}))
  results.push(await measure(name, [...argv], limited))
}
await executor.close()
rmSync(base, { recursive: true, force: true })
const processes = readdirSync('/proc').filter((n) => /^\d+$/.test(n)).length
console.log(JSON.stringify({ host: { processes, cores: navigator.hardwareConcurrency }, sampleMs: defaultMemorySampleMs, results }))
