#!/usr/bin/env bun
import { open, readFile, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { version } from './runtime.json'
import { NodeClient } from './client'
import { credentials, defaults, loadConfig, originOf, pair, profile, savePrivate, stateDirectory } from './config'
import { Docker, dockerJob } from './docker'
import { Host, hostJob } from './host'
import { supervise } from './supervisor'
import { Runner } from './runner'
import { Storage } from './storage'

const zh = (Bun.env.LC_ALL || Bun.env.LC_MESSAGES || Bun.env.LANG || '').startsWith('zh')
const msg = (en: string, cn: string) => zh ? cn : en
const help = `bangent-node ${version}

  bangent-node pair https://HOST    ${msg('Confirm host access, then enter the code from Settings → Devices and storage', '确认主机权限，输入「设置 → 设备与存储」中的配对码')}
  bangent-node start                ${msg('Connect to the Worker in the foreground', '在前台连接到 Worker')}
  bangent-node check                ${msg('Check the local execution environment', '检查本机执行环境')}
  bangent-node mode host|docker     ${msg('Change execution mode on a stopped node', '停止节点后切换执行模式')}

  ${msg('For container isolation: run bangent-node setup --docker and add --docker to pair.', '需要容器隔离时，运行 bangent-node setup --docker，并在配对命令后加 --docker。')}
  bangent-node status | capabilities | doctor
  bangent-node channel manual|stable|preview|pinned   (npm)
  bangent-node update | rollback                      (npm)
  --version, -v    --help, -h`

async function readCode(): Promise<string> {
  const tty = process.stdin.isTTY
  if (tty) {
    process.stderr.write(msg('Pairing code (hidden): ', '配对码（输入不回显）：'))
    process.stdin.setRawMode(true)
  }
  let value = ''
  try {
    for await (const chunk of Bun.stdin.stream()) {
      value += new TextDecoder().decode(chunk)
      if (/\r|\n/.test(value) || value.length > 256 || value.includes('\u0003')) { break }
    }
    if (!/^[\w+/]{43}=$/.test(value.trim())) { throw new Error('Invalid pairing code') }
    return value.trim()
  } finally {
    if (tty) { process.stdin.setRawMode(false); process.stderr.write('\n') }
  }
}

async function lock(home: string): Promise<() => Promise<void>> {
  const path = join(home, 'node.pid')
  if (await Bun.file(path).exists()) {
    const pid = Number(await readFile(path, 'utf8'))
    if (!Number.isSafeInteger(pid) || pid <= 1) { throw new Error('Invalid node.pid') }
    try { process.kill(pid, 0); throw new Error('Already running') } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) { throw error }
    }
    await rm(path)
  }
  const file = await open(path, 'wx', 0o600)
  try { await file.writeFile(String(process.pid)) } finally { await file.close() }
  return () => rm(path, { force: true })
}

let restart = false
let failure = help
function allowHost(origin: string, explicit: boolean): void {
  process.stderr.write(msg(
    `${origin} will be able to run commands as your current user, including access to local files, credentials and the network. No sandbox.\n`,
    `${origin} 将能以当前用户身份直接执行命令，访问本机文件、凭据和网络。没有沙箱隔离。\n`))
  if (explicit) { return }
  failure = msg('Host access not granted. Confirm in a terminal, pass --allow-host explicitly or use Docker.',
    '未授权主机执行。请在终端确认、明确传入 --allow-host 或改用 Docker。')
  if (!process.stdin.isTTY || prompt(msg('Type host to allow:', '输入 host 确认授权：'))?.trim() !== 'host') { throw new Error('Cancelled') }
}

async function main(): Promise<void> {
  const args = Bun.argv.slice(2)
  const [command, value, flag] = args
  if (!args.length || command === '--help' || command === '-h') { process.stdout.write(`${help}\n`); return }
  if (command === '--version' || command === '-v' || command === '--runtime-version') { process.stdout.write(`${version}\n`); return }
  if (command === '--supervise' && args.length === 2) { return supervise(await stateDirectory(), value, { host: hostJob, docker: dockerJob }) }
  const valid = (command === 'pair' && value && (!flag || flag === '--docker' || flag === '--allow-host'))
    || (command === 'mode' && ((value === 'host' && (!flag || flag === '--allow-host')) || (value === 'docker' && !flag)))
    || (command === 'setup' && (!value || value === '--docker') && !flag)
    || (['start', 'check', 'status', 'capabilities', 'doctor'].includes(command) && args.length === 1)
  if (!valid || args.length > 3) { throw new Error(help) }
  failure = msg('Use a non-root account on Linux, macOS or WSL2 with a dedicated writable BANGENT_NODE_HOME.',
    '请使用 Linux、macOS 或 WSL2 的非 root 账号，并确保 BANGENT_NODE_HOME 是专用可写目录。')
  if (process.platform !== 'linux' && process.platform !== 'darwin') { throw new Error('Unsupported platform') }
  const home = await stateDirectory()
  failure = msg('Check node.pid; only one node process may use a state directory.', '请检查 node.pid，每个状态目录只能运行一个节点进程。')
  if (command === 'status' || command === 'capabilities') {
    failure = msg('Check node configuration and pairing.', '请检查节点配置和配对。')
    const config = await loadConfig(home)
    const auth = await Bun.file(join(home, 'credentials.json')).exists() ? await credentials(home) : undefined
    const node = profile(config, auth?.executor ?? 'host')
    const active = (await readdir(home)).filter(file => /^active(-\d+)?\.json$/.test(file)).length
    const pid = Number(await Bun.file(join(home, 'node.pid')).text().catch(() => ''))
    let running = false
    if (Number.isSafeInteger(pid) && pid > 1) { try { process.kill(pid, 0); running = true } catch { /* stale receipt */ } }
    process.stdout.write(JSON.stringify(command === 'capabilities' ? node.runtime?.capabilities : {
      runtime: node.runtime, executor: node.executor, paired: !!auth, running, active, slots: node.slots,
      updatePending: await Bun.file(join(home, 'runtime/pending.json')).exists(),
    }, null, 2) + '\n')
    return
  }
  const unlock = await lock(home)
  try {
    const path = join(home, 'credentials.json')
    if (command === 'pair' || command === 'mode') {
      failure = msg('Finish or stop the previous job before changing this pairing.', '请先完成或停止原任务，再更改配对。')
      if ((await readdir(home)).some(file => /^active(-\d+)?\.json$/.test(file))) { throw new Error('Active job') }
      if (command === 'pair') {
        failure = msg('Use your Worker HTTPS origin. Revoke an existing pairing before replacing it.', '请使用 Worker 的 HTTPS 地址，重新配对前先撤销原配对。')
        const origin = originOf(value)
        if (await Bun.file(path).exists()) { throw new Error('Already paired') }
        const mode = flag === '--docker' ? 'docker' : 'host'
        if (mode === 'host') { allowHost(origin, flag === '--allow-host') }
        failure = msg('Pairing failed. Check the Worker origin and one-time code.', '配对失败，请检查 Worker 地址和一次性配对码。')
        await pair(home, origin, await readCode(), mode)
        process.stdout.write(msg(`Node paired (${mode}). Run bangent-node start.\n`, `已配对（${mode}）。请运行 bangent-node start。\n`))
      } else {
        failure = msg('Pair first. Check credentials.json ownership and mode 0600.', '请先配对，检查 credentials.json 的所有者和权限（0600）。')
        const auth = await credentials(home)
        if (value === 'host') { allowHost(auth.origin, flag === '--allow-host') }
        await savePrivate(path, { ...auth, executor: value })
        process.stdout.write(msg(`Execution mode: ${value}.\n`, `执行模式：${value}。\n`))
      }
      return
    }
    failure = msg('Check config.json, optional maxConcurrentTasks (positive integer), storage roots and permissions. Use absolute, non-overlapping directories.',
      '请检查 config.json、可选的 maxConcurrentTasks（正整数）、存储目录和权限，使用互不重叠的绝对路径。')
    const config = await loadConfig(home)
    failure = msg('Pair first. Check credentials.json ownership and mode 0600.', '请先配对，检查 credentials.json 的所有者和权限（0600）。')
    const auth = await Bun.file(path).exists() ? await credentials(home) : undefined
    if (command === 'start' && !auth) { throw new Error('Missing pairing') }
    const mode = value === '--docker' ? 'docker' : auth?.executor ?? 'host'
    const executor = mode === 'docker' ? new Docker(config, home) : new Host(home)
    if (executor.mode === 'docker') {
      failure = msg('Docker mode: check docker info and the Linux engine.', 'Docker 模式：请检查 docker info 和 Linux 容器引擎。')
      if (config.image !== defaults.image) {
        failure += msg(' Check your local image.', '请确认自定义镜像在本地存在。')
      } else if (command !== 'setup') {
        failure += msg(' Run bangent-node setup --docker.', '请运行 bangent-node setup --docker。')
      }
      failure += msg(' To switch to native execution, run bangent-node mode host.', '如需改用主机执行，运行 bangent-node mode host。')
      await executor.verify(command === 'setup')
    } else {
      failure = msg('Host mode requires an executable /bin/bash.', '主机模式需要可执行的 /bin/bash。')
      await executor.verify()
    }
    if (command === 'doctor') {
      process.stdout.write(`Runtime ${version} · ${process.platform}/${process.arch} · Bun ${Bun.version}\n`)
      process.stdout.write(`Pairing: ${auth ? 'configured' : 'not paired'} · gh: ${Bun.which('gh') ? 'available' : 'not installed'} · ps: ${Bun.which('ps') ? 'available' : 'not installed'}\n`)
    }
    if (command !== 'start' || !auth) {
      process.stdout.write(msg(`Configuration and ${mode} environment OK.\n`, `配置和 ${mode} 环境检查通过。\n`))
      return
    }
    const runner = new Runner(home, executor, new Storage(home, config))
    const node = new NodeClient(auth, profile(config, mode), runner)
    failure = msg('Node disconnected. Check active*.json and the device pairing before restarting.',
      '节点已断开，请检查 active*.json 和设备配对后再启动。')
    process.stdout.write(msg(`Starting ${mode} node for ${auth.origin}.\n`, `正在以 ${mode} 模式连接 ${auth.origin}。\n`))
    const shutdown = new AbortController()
    const detach = () => { shutdown.abort() }
    process.once('SIGINT', detach)
    process.once('SIGTERM', detach)
    const auto = ['stable', 'preview'].includes(Bun.env.BANGENT_NODE_CHANNEL ?? '')
    const boot = Bun.env.BANGENT_NODE_BOOT
    const js = Bun.env.BANGENT_NODE_JS
    let nextCheck = 0
    let checking = false
    const poll = async () => {
      if (!auto || !boot || !js || shutdown.signal.aborted) { return }
      if (Date.now() >= nextCheck) {
        nextCheck = Date.now() + 6 * 60 * 60_000
        const stage = Bun.spawn([js, boot, '--stage'], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore', timeout: 120_000 })
        if (await stage.exited !== 0) { process.stderr.write('Runtime update unavailable. Keeping installed version.\n') }
      }
      if (await Bun.file(join(home, 'runtime/pending.json')).exists()) { node.requestRestart() }
    }
    const check = () => {
      if (checking) { return }
      checking = true
      void poll().catch(() => {}).finally(() => { checking = false })
    }
    const timer = auto ? setInterval(check, 60_000) : undefined
    if (auto) { check() }
    try {
      await node.run(shutdown.signal)
      restart = node.restart && !shutdown.signal.aborted
    } finally {
      if (timer) { clearInterval(timer) }
      process.off('SIGINT', detach)
      process.off('SIGTERM', detach)
    }
  } finally { await unlock() }
  const js = Bun.env.BANGENT_NODE_JS
  const boot = Bun.env.BANGENT_NODE_BOOT
  if (restart && js && boot && process.execve) { process.execve(js, [js, boot, 'start'], Bun.env) }
}

await main().catch(() => { process.stderr.write(`${failure}\n`); process.exitCode = 1 })
