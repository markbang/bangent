// Runs only in the npm launcher. No Worker, job or project file can supply an update URL.
import fs from 'node:fs'
import os from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
const { dirname: directory, filename: fileName } = import.meta
const { version: launcher } = read(join(directory, 'package.json'))
const bundled = read(join(directory, 'dist/runtime.json'))
const home = resolve(process.env.BANGENT_NODE_HOME || join(os.homedir(), '.bangent-node'))
const dir = join(home, 'runtime')
const current = join(dir, 'current.json')
const pending = join(dir, 'pending.json')
const builtin = { version: bundled.version }
const channels = new Set(['manual', 'stable', 'preview', 'pinned'])
const versionPattern = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
function read(path) { return JSON.parse(fs.readFileSync(path, 'utf8')) }
function save(path, value) {
  const tmp = `${path}.${randomUUID()}`
  try {
    fs.writeFileSync(tmp, JSON.stringify(value), { flag: 'wx', mode: 0o600, flush: true })
    fs.renameSync(tmp, path)
  } finally { fs.rmSync(tmp, { force: true }) }
}
function compare(a, b) {
  if (!versionPattern.test(a) || !versionPattern.test(b)) { throw Error('Invalid runtime version') }
  const right = b.split('.')
  for (const [i, part] of a.split('.').entries()) {
    if (+part !== +right[i]) { return +part - +right[i] }
  }
  return 0
}
function privateDirectory(path) {
  if (process.getuid() === 0 || path === '/' || path === os.homedir()) { throw Error('Use a private non-root node directory') }
  fs.mkdirSync(path, { mode: 0o700, recursive: true })
  const info = fs.lstatSync(path)
  if (!info.isDirectory() || info.uid !== process.getuid()) { throw Error('Unsafe runtime directory') }
  fs.chmodSync(path, 0o700)
}
function state() {
  const value = fs.existsSync(current) ? read(current) : { active: builtin, channel: 'manual' }
  if (!channels.has(value.channel) || !versionPattern.test(value.active.version)) { throw Error('Invalid runtime state') }
  if (!value.active.digest || (value.channel !== 'pinned' && compare(bundled.version, value.active.version) >= 0)) {
    value.active = builtin
  }
  if (value.previous && !value.previous.digest) { value.previous = builtin }
  return value
}
function idle() {
  const pidPath = join(home, 'node.pid')
  if (fs.existsSync(pidPath)) {
    const pid = Number(fs.readFileSync(pidPath, 'utf8'))
    if (!Number.isSafeInteger(pid) || pid < 2) { return false }
    try { process.kill(pid, 0); return false } catch (error) { if (error.code !== 'ESRCH') { return false } }
  }
  return !fs.readdirSync(home).some(name => /^active(-\d+)?\.json$/.test(name))
}
function run(program, args, options = {}) {
  const child = spawnSync(program, args, { timeout: 30_000, maxBuffer: 512 * 1024, encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'], ...options })
  if (child.status !== 0) { throw Error(program === 'gh' ? 'GitHub release/attestation verification failed. Check gh auth and connectivity.' : 'Runtime health check failed') }
  return child.stdout.trim()
}
function repository() {
  const repo = process.env.BANGENT_NODE_RELEASE_REPO || 'markbang/bangent'
  if (!/^[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(repo)) { throw Error('Invalid local release repository') }
  return repo
}
function stage(value) {
  const repo = repository()
  const channel = value.channel === 'preview' ? 'preview' : 'stable'
  const gh = (...args) => run('gh', [...args, '--repo', repo], { env: { ...process.env, GH_HOST: 'github.com', GH_PROMPT_DISABLED: '1' } })
  const releases = JSON.parse(gh('release', 'list', '--exclude-drafts', '--limit', '100', '--json', 'tagName'))
  const prefix = `node-runtime-${channel}-v`
  const latest = releases.flatMap(({ tagName }) => tagName.startsWith(prefix) ? [tagName.slice(prefix.length)] : [])
    .filter(name => versionPattern.test(name)).sort(compare).at(-1)
  if (latest === value.rejected) { return false }
  if (!latest || compare(latest, value.active.version) <= 0 || compare(latest, bundled.version) < 0) { return false }
  const tmp = fs.mkdtempSync(join(dir, '.fetch-'))
  try {
    gh('release', 'download', prefix + latest, '--pattern', 'runtime.json', '--dir', tmp)
    const file = join(tmp, 'runtime.json')
    if (fs.statSync(file).size > 16 * 1024 * 1024) { throw Error('Runtime bundle too large') }
    const bytes = fs.readFileSync(file)
    gh('attestation', 'verify', file, '--signer-workflow', `${repo}/.github/workflows/node-runtime.yml`,
      '--source-ref', 'refs/heads/main', '--deny-self-hosted-runners')
    if (hash(fs.readFileSync(file)) !== hash(bytes)) { throw Error('Runtime changed during verification') }
    const artifact = JSON.parse(bytes.toString('utf8'))
    if (artifact.format !== 1 || artifact.protocol !== 1 || artifact.version !== latest || artifact.channel !== channel
      || artifact.bun !== '1.5.0' || typeof artifact.program !== 'string' || !artifact.program) { throw Error('Incompatible runtime release') }
    const digest = hash(artifact.program)
    const name = join(dir, digest + '.js')
    if (!fs.existsSync(name)) { fs.writeFileSync(name, artifact.program, { flag: 'wx', mode: 0o500, flush: true }) }
    save(pending, { version: latest, digest, repo, channel })
    return true
  } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
}
function location(record) {
  if (!record.digest && record.version === bundled.version) { return join(directory, 'dist/cli.js') }
  if (!/^[0-9a-f]{64}$/.test(record.digest) || record.repo !== repository()) { throw Error('Untrusted runtime receipt') }
  const file = join(dir, `${record.digest}.js`)
  if (hash(fs.readFileSync(file)) !== record.digest) { throw Error('Runtime integrity check failed') }
  return file
}
const flags = ['--no-install', '--no-env-file', '--config=/dev/null']
function activate(bun, value, rollback) {
  const next = rollback ? value.previous : read(pending)
  if (!next) { throw Error('No previous runtime') }
  if (!rollback && (next.channel !== (value.channel === 'preview' ? 'preview' : 'stable') || compare(next.version, value.active.version) <= 0)) {
    throw Error('Stale runtime candidate')
  }
  const path = location(next)
  if (!idle()) { throw Error('Finish jobs and stop the node before switching runtimes') }
  if (run(bun, [...flags, path, '--runtime-version']) !== next.version) { throw Error('Runtime version mismatch') }
  run(bun, [...flags, path, 'check'])
  if (!idle()) { throw Error('Node started during update') }
  const updated = { active: next, previous: value.active, channel: rollback ? 'pinned' : value.channel }
  save(current, updated)
  fs.rmSync(pending, { force: true })
  return updated
}
function manage(bun, command, arg) {
  privateDirectory(home)
  privateDirectory(dir)
  const lock = join(dir, 'update.lock')
  if (fs.existsSync(lock)) {
    const pid = Number(fs.readFileSync(lock, 'utf8'))
    if (!Number.isSafeInteger(pid) || pid < 2) { throw Error('Invalid update lock') }
    try { process.kill(pid, 0) } catch (error) { if (error.code === 'ESRCH') { fs.rmSync(lock) } }
  }
  fs.writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 })
  try {
    let value = state()
    if (command === 'channel') {
      if (!channels.has(arg) || !idle()) { throw Error('Stop the node and choose stable, preview, manual or pinned') }
      value.channel = arg
      fs.rmSync(pending, { force: true })
      save(current, value)
    } else if (command === 'rollback') { value = activate(bun, value, true) }
    else if (command === '--stage') {
      if (['stable', 'preview'].includes(value.channel) && !fs.existsSync(pending)) { stage(value) }
      return
    } else {
      if (value.channel === 'pinned') { throw Error('Runtime pinned; change channel first') }
      if (!idle()) { throw Error('Finish jobs and stop the node before updating') }
      if (command === 'update' && !fs.existsSync(pending)) { stage(value) }
      if (fs.existsSync(pending)) {
        try { value = activate(bun, value, false) }
        catch (error) {
          if (command === 'start') { save(current, { ...value, rejected: read(pending).version }) }
          fs.rmSync(pending, { force: true }); throw error
        }
      }
    }
    if (command !== 'start') { process.stdout.write(`Runtime ${value.active.version} · ${value.channel}\n`) }
  } finally { fs.rmSync(lock, { force: true }) }
}
export default function launch(bun, musl) {
  const args = process.argv.slice(2)
  const [cmd, arg] = args
  if (cmd === '--version' || cmd === '-v') { process.stdout.write(`${launcher}\n`); return }
  if (['channel', 'update', '--stage', 'rollback'].includes(cmd)) { return manage(bun, cmd, arg) }
  let value = state()
  if (cmd === 'start' && ['stable', 'preview'].includes(value.channel) && fs.existsSync(pending) && idle()) {
    try { manage(bun, 'start'); value = state() } catch { process.stderr.write('Update not activated. Keeping the current runtime.\n') }
  }
  let path
  try { path = location(value.active) } catch {
    if (!value.previous || cmd !== 'start' || !idle()) { throw Error('Runtime damaged. Verify installation or roll back.') }
    manage(bun, 'rollback'); value = state(); path = location(value.active)
  }
  const env = { ...process.env, BANGENT_NODE_LAUNCHER: launcher, BANGENT_NODE_CHANNEL: value.channel,
    BANGENT_NODE_BOOT: fileName.replace(/runtime\.mjs$/, 'bin.mjs'), BANGENT_NODE_JS: process.execPath }
  delete env.BANGENT_NODE_AOT
  const aot = join(directory, 'dist/linux-x64.aot')
  if (!value.active.digest && bundled.aot && !musl && process.platform === 'linux' && process.arch === 'x64'
    && process.env.BANGENT_NODE_NO_AOT !== '1' && fs.existsSync(aot)) {
    env.BANGENT_NODE_AOT = aot
    process.execve(bun, [bun, '--aot-program-file', aot, ...args], env)
  }
  process.execve(bun, [bun, ...flags, path, ...args], env)
}
