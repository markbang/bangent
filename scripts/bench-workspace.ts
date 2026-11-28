import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { release, tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { openWorkspace } from '../packages/server/src/workspace'

const { values } = parseArgs({
  options: {
    dir: { type: 'string' },
    runs: { type: 'string', default: '9' },
    json: { type: 'boolean', default: false },
  },
})
const runs = Number(values.runs)
const parent = values.dir ?? tmpdir()
const base = mkdtempSync(join(parent, 'bangent-bench-'))
const kib = Buffer.alloc(1024, 'x')

type Case = { name: string; files: number; nodeModules: number; config?: object }

const cases: Case[] = [
  { name: '1k project, all included', files: 1000, nodeModules: 0 },
  { name: '10k project, 9k in node_modules, no exclusions', files: 10_000, nodeModules: 9000, config: { exclude: [], respectGitignore: false } },
  { name: '10k project, default exclusions', files: 10_000, nodeModules: 9000 },
]

function makeProject(root: string, c: Case): void {
  const write = (dir: string, count: number, prefix: string) => {
    for (let i = 0; i < count; i++) {
      const sub = join(dir, `d${Math.floor(i / 100)}`)
      if (i % 100 === 0) mkdirSync(sub, { recursive: true })
      writeFileSync(join(sub, `${prefix}${i}.txt`), kib)
    }
  }
  mkdirSync(root, { recursive: true })
  write(join(root, 'src'), c.files - c.nodeModules, 'f')
  if (c.nodeModules > 0) write(join(root, 'node_modules'), c.nodeModules, 'm')
  if (c.config) {
    mkdirSync(join(root, '.bangent'))
    writeFileSync(join(root, '.bangent/checkpoint.json'), JSON.stringify(c.config))
  }
}

const p50 = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!

function filesystemOf(path: string): string {
  const result = Bun.spawnSync(['stat', '-f', '-c', '%T', path])
  return result.exitCode === 0 ? result.stdout.toString().trim() : 'unknown'
}

type Row = { case: string; included: number; first: number[]; steady: number[]; tier: string }
const rows: Row[] = []

try {
  for (const [index, c] of cases.entries()) {
    const project = join(base, `project-${index}`)
    makeProject(project, c)

    const first: number[] = []
    let tier = ''
    let included = 0
    for (let run = 0; run < runs; run++) {
      const data = join(base, `data-${index}-${run}`)
      const ws = await openWorkspace({ dataDir: data })
      const binding = await ws.bind('bench', project, 'bench')
      const started = performance.now()
      const entry = await ws.checkpoint(binding, 'manual')
      first.push(performance.now() - started)
      tier = entry.tier
      included = entry.files
      ws.close()
      rmSync(data, { recursive: true, force: true })
    }

    const data = join(base, `data-${index}-steady`)
    const ws = await openWorkspace({ dataDir: data })
    const binding = await ws.bind('bench', project, 'bench')
    await ws.checkpoint(binding, 'manual')
    const steady: number[] = []
    for (let run = 0; run < runs; run++) {
      writeFileSync(join(project, 'src/d0/f0.txt'), `edit ${run}`)
      const started = performance.now()
      await ws.checkpoint(binding, 'turn-end')
      steady.push(performance.now() - started)
      await ws.gc({ keepPerWorkspace: 3 })
    }
    ws.close()
    rmSync(data, { recursive: true, force: true })
    rmSync(project, { recursive: true, force: true })
    rows.push({ case: c.name, included, first, steady, tier })
  }
} finally {
  rmSync(base, { recursive: true, force: true })
}

const env = { os: `${process.platform} ${release()}`, filesystem: filesystemOf(parent), bun: Bun.version, runs, location: parent }
if (values.json) {
  console.log(JSON.stringify({ env, rows }, null, 2))
} else {
  console.log(`${env.os}, ${env.filesystem} at ${env.location}, bun ${env.bun}, p50 of ${runs} runs, 1 KiB files (packed), tier for larger files: ${rows[0]?.tier}`)
  console.log('| Case | Included files | First checkpoint p50 (empty store) | Repeat checkpoint p50 (one file changed) |')
  console.log('| --- | --- | --- | --- |')
  for (const r of rows) {
    console.log(`| ${r.case} | ${r.included} | ${p50(r.first).toFixed(1)} ms | ${p50(r.steady).toFixed(1)} ms |`)
  }
}
