import { rm, mkdir, copyFile } from 'node:fs/promises'
import { join } from 'node:path'
import { version, protocol } from './src/runtime.json'

const root = import.meta.dir
const dist = join(root, 'npm/dist')
await rm(dist, { recursive: true, force: true })
await mkdir(dist)
await copyFile(join(root, '../../LICENSE'), join(dist, 'LICENSE'))
const entry = join(root, 'src/cli.ts')
const bundle = await Bun.build({ entrypoints: [entry], target: 'bun', outdir: dist })
if (!bundle.success) { throw new AggregateError(bundle.logs) }
// The program file is native code, not portable JS. Always ship the portable runtime too.
let aot: string | undefined
if (process.platform === 'linux' && process.arch === 'x64' && Bun.version === '1.5.0') {
  const target = join(dist, 'linux-x64.aot')
  const compile = Bun.spawn([process.execPath, 'build', '--compile', '--aot', '--target=bun-linux-x64-baseline',
    '--no-compile-runtime', entry, '--outfile', target], { stdout: 'inherit', stderr: 'inherit' })
  if (await compile.exited !== 0) { throw new Error('AOT build failed') }
  aot = Bun.revision
}
await Bun.write(join(dist, 'runtime.json'), JSON.stringify({ version, protocol, aot }))
