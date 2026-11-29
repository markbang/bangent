import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

export const piVersion = '1.6.1'

/** The pinned Pi CLI bundle, run with Node (`docs/spikes/pi-rpc.md` §5). */
export function resolvePiCli(): string {
  let entry: string
  try {
    entry = Bun.resolveSync('@earendil-works/pi-coding-agent', import.meta.dir)
  } catch (error) {
    throw new Error(`@earendil-works/pi-coding-agent@${piVersion} is not installed; run \`bun install --frozen-lockfile\``, { cause: error })
  }
  const root = resolve(dirname(entry), '..')
  const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
  if (version !== piVersion) throw new Error(`installed Pi is ${version} at ${root}; bangent is pinned to ${piVersion}`)
  const cli = join(root, 'dist/bundle/cli.js')
  if (!existsSync(cli)) throw new Error(`Pi ${piVersion} at ${root} has no ${cli}; reinstall it`)
  return cli
}

export function resolveNode(): string {
  const node = Bun.which('node')
  if (!node) throw new Error('node is not on PATH; Pi runs with Node')
  return node
}
