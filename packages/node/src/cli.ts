#!/usr/bin/env bun
import { open, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { version } from '../npm/package.json'
import { NodeClient } from './client'
import { credentials, defaults, loadConfig, originOf, pair, profile, stateDirectory } from './config'
import { Docker } from './docker'
import { Runner } from './runner'
import { Storage } from './storage'

const zh = (Bun.env.LC_ALL || Bun.env.LC_MESSAGES || Bun.env.LANG || '').startsWith('zh')
const msg = (en: string, cn: string) => zh ? cn : en
const help = `bangent-node ${version}

  bangent-node setup                ${msg('Build the default sandbox and check Docker', '构建默认沙箱镜像并检查 Docker')}
  bangent-node pair https://HOST    ${msg('Enter the code from Settings → Devices and storage', '输入「设置 → 设备与存储」中的配对码')}
  bangent-node start                ${msg('Connect to the Worker in the foreground', '在前台连接到 Worker')}
  bangent-node check                ${msg('Check configuration and image without building', '检查配置和镜像，不构建')}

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

let failure = help
async function main(): Promise<void> {
  const args = Bun.argv.slice(2)
  const [command, origin] = args
  if (!args.length || command === '--help' || command === '-h') { process.stdout.write(`${help}\n`); return }
  if (command === '--version' || command === '-v') { process.stdout.write(`${version}\n`); return }
  if (!['setup', 'pair', 'start', 'check'].includes(command) || args.length !== (command === 'pair' ? 2 : 1)) { throw new Error(help) }
  failure = msg('Use a non-root account on Linux, macOS or WSL2 with a dedicated writable BANGENT_NODE_HOME.',
    '请使用 Linux、macOS 或 WSL2 的非 root 账号，并确保 BANGENT_NODE_HOME 是专用可写目录。')
  if (process.platform !== 'linux' && process.platform !== 'darwin') { throw new Error('Unsupported platform') }
  const home = await stateDirectory()
  failure = msg('Check node.pid; only one node process may use a state directory.', '请检查 node.pid，每个状态目录只能运行一个节点进程。')
  const unlock = await lock(home)
  try {
    if (command === 'pair') {
      failure = msg('Pairing failed. Check HTTPS origin, existing credentials.json and the one-time code.',
        '配对失败，请检查 HTTPS 地址、已有的 credentials.json 和一次性配对码。')
      await pair(home, originOf(origin), await readCode())
      process.stdout.write(msg('Node paired. Run bangent-node start.\n', '已配对。请运行 bangent-node start。\n'))
      return
    }
    failure = msg('Check config.json, storage roots and permissions. Use absolute, non-overlapping directories.',
      '请检查 config.json、存储目录和权限，使用互不重叠的绝对路径。')
    const config = await loadConfig(home)
    const docker = new Docker(config)
    failure = msg('Check docker info and access to the local Linux Docker engine.', '请运行 docker info，检查本地 Linux Docker 引擎及访问权限。')
    if (config.image !== defaults.image) {
      failure += msg(' Check that your custom image exists locally.', '请确认自定义镜像在本地存在。')
    } else if (command !== 'setup') {
      failure += msg(' Run bangent-node setup to build the sandbox.', '运行 bangent-node setup 构建沙箱。')
    }
    await docker.verify(command === 'setup')
    if (command === 'check' || command === 'setup') {
      process.stdout.write(msg('Node configuration and Docker image OK.\n', '节点配置和 Docker 镜像检查通过。\n'))
      if (command === 'setup') {
        const next = await Bun.file(join(home, 'credentials.json')).exists() ? 'start' : 'pair https://HOST'
        process.stdout.write(`${msg('Next: ', '下一步：')}bangent-node ${next}\n`)
      }
      return
    }
    failure = msg('Pair first. Check credentials.json ownership and mode 0600.', '请先配对，检查 credentials.json 的所有者和权限（0600）。')
    const auth = await credentials(home)
    const runner = new Runner(home, docker, new Storage(home, config))
    const node = new NodeClient(auth, profile(config), runner)
    failure = msg('Node disconnected. Check active.json, Docker and the device pairing before restarting.',
      '节点已断开，请检查 active.json、Docker 和设备配对后再启动。')
    process.stdout.write(msg('Node started. Check device status in your Worker.\n', '节点已启动，请在 Worker 中查看设备状态。\n'))
    const shutdown = new AbortController()
    const detach = () => { shutdown.abort() }
    process.once('SIGINT', detach)
    process.once('SIGTERM', detach)
    try { await node.run(shutdown.signal) } finally {
      process.off('SIGINT', detach)
      process.off('SIGTERM', detach)
    }
  } finally { await unlock() }
}

await main().catch(() => { process.stderr.write(`${failure}\n`); process.exitCode = 1 })
