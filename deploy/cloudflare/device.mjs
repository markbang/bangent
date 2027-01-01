import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function startDevice(home, endpoint, name, code) {
  const cli = (args) => spawn('bun', ['packages/node/src/cli.ts', ...args], {
    env: { ...process.env, BANGENT_NODE_HOME: home },
    stdio: ['pipe', 'ignore', 'ignore'],
  })
  const pair = cli(['pair', endpoint, process.env.BANGENT_TEST_DOCKER === '1' ? '--docker' : '--allow-host'])
  pair.stdin.end(code)
  assert.equal((await once(pair, 'exit'))[0], 0, 'Pairing the test device failed')
  const path = `${home}-storage`
  await mkdir(path)
  const config = { name, roots: [path], storage: [{ id: 'disk', kind: 'volume', path, quotaBytes: 50_000_000 }] }
  await writeFile(join(home, 'config.json'), JSON.stringify(config))
  return cli(['start'])
}
