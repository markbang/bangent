import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import type { Counts, Evidence } from './gateway'
import { collect, userDigest, verifyBrowser } from './proof'
import { preflight, runCase } from './run'
import { Rejected, requireThat } from './text'

export function spent(directory: string) {
  const files = readdirSync(directory)
  requireThat(files.length <= 40 && files.every((_, i) => {
    const name = `${i + 1}.json`
    return files.includes(name) && lstatSync(join(directory, name)).isFile()
  }), 'budget-shape')
  return files.length
}

export function openCase(directory: string, budget: string, expected: number) {
  requireThat(isAbsolute(directory) && resolve(directory) === directory && realpathSync(dirname(directory)) === dirname(directory) &&
    !directory.startsWith(`${budget}/`) && directory !== budget && (expected === 1 || expected === 2), 'case-path-or-count')
  try {mkdirSync(directory, { mode: 0o700 })} catch {throw new Rejected('case-unavailable')}
  const fd = openSync(join(directory, 'meter.jsonl'), 'wx', 0o600)
  const events: Array<string> = [], digests: Array<string> = []
  let before = 0, reserved = 0, copyFailure = ''
  const record: Evidence['record'] = entry => {
    writeFileSync(fd, `${JSON.stringify(entry)}\n`)
    fsyncSync(fd)
    events.push(String(entry.event))
    if (entry.event === 'armed') {requireThat(digests.length < expected, 'extra-arm')}
    if (entry.event === 'reserved') {
      reserved++
      requireThat(entry.slot === before + reserved, 'slot-order')
    }
  }
  const evidence: Evidence & { collect: (source: string) => Promise<void> } = {
    record,
    inspect(messages) {
      requireThat(digests.length < expected, 'extra-input')
      const sha256 = userDigest(messages)
      digests.push(sha256)
      record({ at: Date.now(), event: 'latest-user', sha256 })
    },
    async collect(source) {
      try {collect(source, directory)} catch (error) {copyFailure = Rejected.reason(error, 'collection')}
    },
  }
  function begin() {
    before = spent(budget)
    record({ at: Date.now(), event: 'begin', before, expected })
    requireThat(before + expected <= 40, 'budget-exhausted')
  }
  function verify(counts: Counts) {
    requireThat(!copyFailure, copyFailure)
    requireThat(counts.sdkCalls === expected && reserved === expected && spent(budget) === before + expected, 'budget-counts')
    for (const key of ['armed', 'attempt', 'latest-user', 'reserved', 'sdk', 'post', 'meta', 'first-delta', 'matched', 'complete']) {
      requireThat(events.filter(name => name === key).length === expected, 'meter-counts')
    }
    requireThat(events.at(-1) === 'verified', 'meter-incomplete')
    verifyBrowser(directory, digests, counts)
  }
  function finish(reason: string) {
    try {record({ event: 'result', at: Date.now(), reason, expected, reserved, copyFailure })} finally {closeSync(fd)}
  }
  return { evidence, begin, verify, finish }
}

if (import.meta.main) {
  let reason = 'startup'
  try {
    const { budgetDir } = preflight(process.env)
    const [directory, expected] = Bun.argv.slice(2)
    requireThat(Bun.argv.length === 4 && (expected === '1' || expected === '2'), 'usage')
    const audit = openCase(directory, budgetDir, Number(expected))
    try {
      audit.begin()
      const counts = await runCase(audit.evidence)
      audit.verify(counts)
      reason = 'ok'
    } catch (error) {reason = Rejected.reason(error, 'case-failed')}
    finally {audit.finish(reason)}
  } catch (error) {reason = Rejected.reason(error, 'supervisor')}
  process.stdout.write(`Live Pi: ${reason}\n`)
  if (reason !== 'ok') {process.exitCode = 1}
}
