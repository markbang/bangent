import { join } from 'node:path'
import dockerfile from '../../../deploy/node/Dockerfile' with { type: 'text' }
import { defaults } from './config'
import type { Config } from './config'
import type { Task } from './runner'
import { Supervisor } from './supervisor'
import type { JobContext } from './supervisor'

async function docker(...args: Array<string>): Promise<string> {
  const proc = Bun.spawn(['docker', ...args], { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' })
  const [code, result] = await Promise.all([proc.exited, new Response(proc.stdout).text()])
  if (code !== 0) { throw new Error('Docker command failed. Check the Docker daemon, image and permissions.') }
  return result.trim()
}

// The empty record commits the entire stream. A closed or truncated pipe must not run the job.
const importEnvironment = `exec 2>&1
while :; do
  IFS= read -r BANGENT_ENTRY || exit 125
  [[ -n $BANGENT_ENTRY ]] || break
  export -- "$BANGENT_ENTRY" || exit 125
done
unset BANGENT_ENTRY
exec /bin/bash /run/bangent-job </dev/null`

export function dockerJob({ name, environment }: JobContext) {
  const records = Object.entries(environment).map(([key, value]) => `${key}=${value}\n`)
  if (!records.length) { throw new Error('Missing command environment') }
  const child = Bun.spawn(['docker', 'start', '--attach', '--interactive', name], {
    stdin: new TextEncoder().encode(records.join('') + '\n'), stdout: 'pipe', stderr: 'ignore',
  })
  return {
    child,
    async stop(completed: boolean) {
      if (!completed) {
        child.kill()
        await docker('rm', '-f', name)
        return
      }
      const state = await docker('inspect', '--format', '{{.State.Status}}:{{.State.ExitCode}}', name)
      if (state !== `exited:${child.exitCode}`) { throw new Error('Docker attachment interrupted') }
    },
  }
}

export class Docker extends Supervisor {
  readonly mode = 'docker'
  constructor(private readonly config: Config, home: string) { super(home) }

  async verify(buildDefault = false): Promise<void> {
    if (process.getuid?.() === 0) { throw new Error('Start the node as a non-root Docker user.') }
    if (await docker('info', '--format', '{{.OSType}}') !== 'linux') { throw new Error('Use a Linux Docker engine.') }
    if (buildDefault && this.config.image === defaults.image) {
      const build = Bun.spawn(['docker', 'build', '--tag', defaults.image, '-'], {
        stdin: new TextEncoder().encode(dockerfile), stdout: 'inherit', stderr: 'inherit',
      })
      if (await build.exited !== 0) { throw new Error('Docker build failed.') }
    }
    await docker('image', 'inspect', '--format', '{{.Id}}', this.config.image)
  }

  override async start(task: Task): Promise<void> {
    const { image, network, gpu, cpus, memoryMiB } = this.config
    if (task.gpu && !gpu) { throw new Error('GPU not enabled') }
    const attached = task.environment && Object.keys(task.environment).length > 0
    const args = [
      'create', '--name', task.name, '--init', '--pull', 'never', '--network', network, '--read-only',
      '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--user', `${process.getuid?.()}:${process.getgid?.()}`,
      '--pids-limit', '512', '--cpus', String(cpus), '--memory', `${memoryMiB}m`,
      ...(attached ? ['--interactive', '--log-driver', 'none'] : ['--log-driver', 'local', '--log-opt', 'max-size=16m', '--log-opt', 'max-file=2']),
      '--tmpfs', '/tmp:rw,nosuid,nodev,size=512m,mode=1777', '--env', 'HOME=/cache', '--workdir', '/workspace',
      '--env', 'BANGENT_HOME=/pi-home',
      '--mount', `type=bind,src=${join(task.root, 'pi-home')},dst=/pi-home,readonly,bind-recursive=disabled`,
      '--env', 'BANGENT_WORKSPACE=/workspace', '--env', 'BANGENT_MOUNTS=/mnt',
      '--mount', `type=bind,src=${join(task.root, 'workspace')},dst=/workspace`,
      '--mount', `type=bind,src=${join(task.root, 'cache')},dst=/cache`,
      '--mount', `type=bind,src=${join(task.root, 'job.sh')},dst=/run/bangent-job,readonly`,
    ]
    for (const env of ['HTTP_PROXY', 'HTTPS_PROXY', 'FTP_PROXY', 'NO_PROXY', 'ALL_PROXY']) {
      // Docker otherwise injects the host's configured proxy credentials into new containers.
      args.push('--env', `${env}=`, '--env', `${env.toLowerCase()}=`)
    }
    for (const { source, id, readOnly } of task.mounts) {
      args.push('--mount', `type=bind,src=${source},dst=/mnt/${id}${readOnly ? ',readonly,bind-recursive=disabled' : ''}`)
    }
    if (task.gpu && gpu) { args.push('--gpus', gpu === 'all' ? gpu : `device=${gpu}`) }
    await docker(...args, '--entrypoint', '/bin/bash', image, '-c', attached ? importEnvironment : 'exec 2>&1; exec /bin/bash /run/bangent-job')
    if (attached) { return super.start(task) }
    await docker('start', task.name)
  }

  override async follow(name: string, output: (text: string) => Promise<void>, signal: AbortSignal): Promise<number> {
    if (await this.exists(name)) { return super.follow(name, output, signal) }
    const status = await docker('inspect', '--format', '{{.State.Status}}', name)
    if (status !== 'running' && status !== 'exited') { throw new Error('Cannot attach to an unstarted job') }
    signal.throwIfAborted()
    const logs = Bun.spawn(['docker', 'logs', '--follow', name], { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' })
    const stop = () => { logs.kill() }
    signal.addEventListener('abort', stop, { once: true })
    const decoder = new TextDecoder()
    try {
      for await (const data of logs.stdout) {
        for (let i = 0; i < data.length; i += 32_768) {
          const text = decoder.decode(data.subarray(i, i + 32_768), { stream: true })
          if (text) { await output(text) }
        }
      }
      const tail = decoder.decode()
      if (tail) { await output(tail) }
      signal.throwIfAborted()
      if (await logs.exited !== 0) { throw new Error('Docker logs interrupted') }
    } finally {
      signal.removeEventListener('abort', stop)
      if (logs.exitCode === null) { logs.kill() }
    }
    const state = await docker('inspect', '--format', '{{.State.Status}}:{{.State.ExitCode}}', name)
    if (!/^exited:\d+$/.test(state)) { throw new Error('Unknown Docker exit state') }
    return Number(state.split(':')[1])
  }

  override async discard(name: string): Promise<void> {
    if (await this.exists(name)) { await super.discard(name) }
    await docker('rm', '-f', name).catch(async () => {
      const found = await docker('ps', '-aq', '--filter', `name=^/${name}$`)
      if (found) { throw new Error('Cannot remove job container') }
    })
  }
}
