#!/usr/bin/env bun
import { open, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { NodeClient } from './client'
import { credentials, loadConfig, originOf, pair, profile, stateDirectory } from './config'
import { Docker } from './docker'
import { Runner } from './runner'
import { Storage } from './storage'

const help = 'bangent-node pair https://YOUR-WORKER | start | check'

async function readCode(): Promise<string> {
  const tty = process.stdin.isTTY
  if (tty) {
    process.stderr.write('Pairing code (hidden): ')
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
  const [command, origin, extra] = Bun.argv.slice(2)
  if (command === '--help' || command === '-h') { process.stdout.write(`${help}\n`); return }
  if (extra || !['pair', 'start', 'check'].includes(command) || (command === 'pair') !== !!origin) { throw new Error(help) }
  failure = 'Use a non-root account on Linux, macOS or WSL2 with a dedicated writable BANGENT_NODE_HOME.'
  if (process.platform !== 'linux' && process.platform !== 'darwin') { throw new Error('Unsupported platform') }
  const home = await stateDirectory()
  failure = 'Check node.pid; only one node process may use a state directory.'
  const unlock = await lock(home)
  try {
    if (command === 'pair') {
      failure = 'Pairing failed. Check HTTPS origin, existing credentials.json and the one-time code.'
      await pair(home, originOf(origin), await readCode())
      process.stdout.write('Node paired. Run bangent-node start.\n')
      return
    }
    failure = 'Check config.json, storage roots and permissions. Use absolute, non-overlapping directories.'
    const config = await loadConfig(home)
    failure = 'Check the Linux Docker engine and local sandbox image. Run deploy/node/install.sh to build it.'
    const docker = new Docker(config)
    await docker.verify()
    if (command === 'check') { process.stdout.write('Node configuration and Docker image OK.\n'); return }
    failure = 'Pair first. Check credentials.json ownership and mode 0600.'
    const auth = await credentials(home)
    const runner = new Runner(home, docker, new Storage(home, config))
    const node = new NodeClient(auth, profile(config), runner)
    failure = 'Node disconnected. Check active.json, Docker and the device pairing before restarting.'
    process.stdout.write('Node started. Check device status in your Worker.\n')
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
