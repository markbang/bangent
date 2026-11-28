import { chmodSync, existsSync, mkdirSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { overlayArgv, overlayPathProblem } from '../executor/overlay'
import { isOpaqueDir, makeWhiteout, setOpaqueDir } from '../workspace/native'
import { Layer } from './layer'
import { MainLock } from './lock'

export { type Base } from './base'
export { type Change, Layer, LayerError, type LayerErrorCode } from './layer'
export { MainLock } from './lock'
export { lookup, type View } from './view'

const toolPath = '/usr/bin:/bin:/usr/sbin:/sbin'
const findTool = (name: string) => Bun.which(name, { PATH: `${process.env.PATH ?? ''}:${toolPath}` }) ?? undefined

/** What every new chat runs on: one layer per chat over the main folder, under `dir` (ADR 0010). */
export class Layers {
  readonly lock = new MainLock()
  readonly main: string
  readonly dir: string
  readonly #layers = new Map<string, Layer>()

  constructor(main: string, dir: string) {
    mkdirSync(main, { recursive: true })
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    this.main = realpathSync(main)
    this.dir = realpathSync(dir)
  }

  of(chatId: string): Layer {
    let layer = this.#layers.get(chatId)
    if (!layer) this.#layers.set(chatId, (layer = new Layer(this.main, this.dir, chatId, this.lock)))
    return layer
  }

  /** The chat whose layer `root` is, when it is one of these layers. */
  chatOf(root: string): string | undefined {
    const at = resolve(root)
    return dirname(at) === this.dir ? at.slice(this.dir.length + 1) : undefined
  }

  /** Removes what a probe of a stopped server left. */
  sweep(): void {
    for (const name of readdirSync(this.dir)) if (name.startsWith('.probe-')) removeProbe(join(this.dir, name))
  }

  /**
   * Whether a command can run on a layer here, by running one: an overlay of the main folder mounted in a user and mount
   * namespace of its own, a write that lands in the layer and not in main, and a whiteout and an opaque directory the server
   * makes itself. `undefined` when all of it works, else why not, in words a user can act on.
   */
  async probe(timeoutMs = 10_000): Promise<string | undefined> {
    const problem = await this.#probe(timeoutMs)
    if (problem === undefined) return undefined
    return `chats run on a layer over the main folder, which needs Linux 5.11 or later with unprivileged user namespaces and overlayfs in them: ${problem}. On Ubuntu 23.10 and later, allow them with \`sudo sysctl kernel.apparmor_restrict_unprivileged_userns=0\`; in Docker, also run the container with security_opt seccomp=unconfined and apparmor=unconfined, as deploy/docker-compose.yml does`
  }

  async #probe(timeoutMs: number): Promise<string | undefined> {
    if (process.platform !== 'linux') return `this is ${process.platform}`
    for (const path of [this.main, this.dir]) {
      const problem = overlayPathProblem(path)
      if (problem) return problem
    }
    const tools = { unshare: findTool('unshare'), mount: findTool('mount'), setpriv: findTool('setpriv') }
    const missing = Object.entries(tools).filter(([, path]) => path === undefined).map(([name]) => name)
    if (missing.length > 0) return `${missing.join(', ')} (util-linux) not found on PATH`
    const probe = join(this.dir, `.probe-${process.pid}-${crypto.randomUUID()}`)
    const upper = join(probe, 'upper')
    const work = join(probe, 'work')
    mkdirSync(upper, { recursive: true, mode: 0o700 })
    mkdirSync(work, { mode: 0o700 })
    try {
      try {
        makeWhiteout(join(probe, 'whiteout'))
        mkdirSync(join(probe, 'opaque'))
        setOpaqueDir(join(probe, 'opaque'))
        if (!isOpaqueDir(join(probe, 'opaque'))) return `${this.dir} does not keep the user.overlay.opaque attribute`
      } catch (error) {
        return `${this.dir} cannot hold a layer's marks (${error instanceof Error ? error.message : String(error)})`
      }
      const name = `.bangent-layer-probe-${crypto.randomUUID()}`
      const argv = overlayArgv(tools as { unshare: string; mount: string; setpriv: string }, { lower: this.main, upper, work }, '', ['/bin/sh', '-c', `echo ok > ${name}`])
      const proc = Bun.spawn(argv, { cwd: this.main, env: { PATH: process.env.PATH ?? toolPath }, stdin: 'ignore', stdout: 'ignore', stderr: 'pipe' })
      const timer = setTimeout(() => proc.kill('SIGKILL'), timeoutMs)
      const [code, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()])
      clearTimeout(timer)
      if (code !== 0) return `a test command on a layer failed (${proc.signalCode ?? `exit ${code}`}${stderr.trim() === '' ? '' : `: ${stderr.trim().split('\n').at(-1)}`})`
      if (existsSync(join(this.main, name))) {
        rmSync(join(this.main, name), { force: true })
        return 'a test command on a layer wrote to the main folder itself'
      }
      if (!existsSync(join(upper, name))) return 'a test command on a layer left no change in the layer'
      return undefined
    } finally {
      removeProbe(probe)
    }
  }
}

/** overlayfs leaves `work/work` with mode 0, which must be opened up before it can be removed. */
function removeProbe(probe: string): void {
  try {
    chmodSync(join(probe, 'work', 'work'), 0o700)
  } catch {}
  rmSync(probe, { recursive: true, force: true })
}
