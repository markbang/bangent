import { argv, env, file, stdin, write } from 'bun'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { NodeClient } from '../../packages/node/src/client'
import { credentials, defaults, pair, profile } from '../../packages/node/src/config'
import { Docker } from '../../packages/node/src/docker'
import { Runner } from '../../packages/node/src/runner'
import { Storage } from '../../packages/node/src/storage'

const [home, origin, name] = argv.slice(2)
await mkdir(home, { mode: 0o700 })
const path = home + '-storage'
await mkdir(path)
await pair(home, origin, (await stdin.text()).trim())
const config = { ...defaults, name, roots: [path], storage: [{ id: 'disk', kind: 'volume', path, quotaBytes: 50_000_000 }] }
const stub = {
  mode: 'docker',
  async start(task) {
    const dir = join(task.root, 'workspace')
    const data = await file(join(dir, 'notes/intro.md')).text()
    if ((await file(join(task.root, 'job.sh')).text()) !== 'cat notes/intro.md >> result.txt; echo done') {
      throw new Error('Unexpected command')
    }
    await write(
      join(dir, 'result.txt'),
      (await file(join(dir, 'result.txt'))
        .text()
        .catch(() => '')) + data,
    )
  },
  async follow(_, output) {
    await output('done\n')
    return 0
  },
  async discard() {},
}
const sandbox = env.BANGENT_TEST_DOCKER === '1' ? new Docker(config) : stub
const runner = new Runner(home, sandbox, new Storage(home, config))
try {
  await new NodeClient(await credentials(home), profile(config), runner).run(new AbortController().signal)
} catch (error) {
  if (!error.message.startsWith('Connection revoked or replaced')) {
    throw error
  }
}
