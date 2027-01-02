import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { Supervisor } from './supervisor'
import type { JobContext } from './supervisor'

export class Host extends Supervisor {
  readonly mode = 'host'
  async verify(): Promise<void> { await access('/bin/bash', constants.X_OK) }
}

export function hostJob({ dir, root, environment }: JobContext) {
  const cwd = join(root, 'workspace')
  const { HOME, USER, LOGNAME, LANG, LC_ALL, PATH, TMPDIR, SHELL } = Bun.env
  const child = Bun.spawn(['/bin/bash', '-c', 'exec 2>&1; exec /bin/bash "$1"', 'bangent-node', join(root, 'job.sh')], {
    cwd, detached: true, stdin: 'ignore', stdout: 'pipe', stderr: 'ignore',
    env: { ...environment, HOME, USER, LOGNAME, LANG, LC_ALL, PATH, TMPDIR, SHELL, BANGENT_WORKSPACE: cwd, BANGENT_HOME: join(root, 'pi-home'), BANGENT_MOUNTS: join(dir, 'mounts') },
  })
  return {
    child,
    stop() {
      // Background children can keep stdout open after Bash exits.
      try { process.kill(-child.pid, 'SIGKILL') } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) { throw error }
      }
    },
  }
}
