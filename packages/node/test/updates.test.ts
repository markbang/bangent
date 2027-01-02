import { expect, test } from 'bun:test'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const program = (version: string) => `if (Bun.argv[2] === 'check' && Bun.env.BAD_HEALTH) process.exit(1); process.stdout.write('${version}')`

// Only the release store/verifier is external. Run the actual launcher + portable runtime under Node and Bun.
test.skipIf(process.getuid?.() === 0)('updates verify the trusted workflow, refuse active jobs, health check before activation and pin rollback', async () => {
  const root = await mkdtemp(join(tmpdir(), 'node-updates-'))
  const home = join(root, 'state')
  const dist = join(root, 'dist')
  try {
    await mkdir(dist)
    await mkdir(home)
    const launcher = join(root, 'run.mjs')
    await copyFile(join(import.meta.dir, '../npm/runtime.mjs'), join(root, 'runtime.mjs'))
    await writeFile(launcher, `import launch from './runtime.mjs'; launch(${JSON.stringify(process.execPath)}, false)`)
    await writeFile(join(root, 'package.json'), '{"version":"1.0.0"}')
    await writeFile(join(dist, 'runtime.json'), '{"version":"1.0.0","protocol":1}')
    await writeFile(join(dist, 'cli.js'), program('1.0.0'))
    await writeFile(join(root, 'gh'), `#!/bin/bash
set -eu
[[ "$*" == *'--repo markbang/bangent' ]] || exit 2
case "$1 $2" in
 'release list') echo '[{"tagName":"node-runtime-stable-v1.1.0"}]' ;;
 'release download') cp "$RELEASE" "$7/runtime.json" ;;
 'attestation verify')
    [[ "$*" == *'--signer-workflow markbang/bangent/.github/workflows/node-runtime.yml --source-ref refs/heads/main --deny-self-hosted-runners'* ]]
    [[ -z \${DENY:-} ]] ;;
 *) exit 3 ;;
esac\n`, { mode: 0o755 })
    const release = join(root, 'bundle')
    await writeFile(release, JSON.stringify({ version: '1.1.0', format: 1, protocol: 1, bun: '1.5.0', channel: 'stable', program: program('1.1.0') }))
    const run = async (args: Array<string>, flags: Record<string, string> = {}) => {
      const proc = Bun.spawn(['node', launcher, ...args], { cwd: root, env: {
        PATH: `${root}:${Bun.env.PATH}`, HOME: root, BANGENT_NODE_HOME: home, RELEASE: release, ...flags,
      }, stderr: 'ignore', stdout: 'pipe' })
      const [code, out] = await Promise.all([proc.exited, new Response(proc.stdout).text()])
      return { code, out }
    }
    expect((await run(['update'], { DENY: '1' })).code).not.toBe(0)
    expect((await run(['update'], { BAD_HEALTH: '1' })).code).not.toBe(0)
    expect((await run(['status'])).out).toBe('1.0.0')
    expect((await run(['channel', 'stable'])).code).toBe(0)
    const receipt = join(home, 'active-20.json')
    await writeFile(receipt, '{}')
    expect((await run(['--stage'])).code).toBe(0)
    expect((await run(['update'])).code).not.toBe(0)
    expect((await run(['start'])).out).toBe('1.0.0')
    await rm(receipt)
    expect((await run(['start'])).out).toBe('1.1.0')
    expect((await run(['rollback'])).out).toContain('pinned')
    expect((await run(['update'])).code).not.toBe(0)
    expect((await run(['status'])).out).toBe('1.0.0')
  } finally { await rm(root, { recursive: true, force: true }) }
}, 20_000)
