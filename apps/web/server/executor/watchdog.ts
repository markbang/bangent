import { type ChildProcess, spawn } from 'node:child_process'

/**
 * Fixed script; it reads `+ <pgid>` / `- <pgid>` lines from its stdin. Its stdin is the only reference to the pipe,
 * held by the runtime process: when that process dies for any reason, `read` sees EOF and every registered group is killed.
 */
const script = `
groups=
while read -r op id; do
  case $op in
    +) groups="$groups $id" ;;
    -) rest=; for g in $groups; do [ "$g" = "$id" ] || rest="$rest $g"; done; groups=$rest ;;
  esac
done
for g in $groups; do kill -s KILL -- "-$g" 2>/dev/null; done
`

export const watchdogName = 'bangent-executor-watchdog'

/** Kills every registered process group when the runtime process exits, including on SIGKILL. */
export class Watchdog {
  private readonly child: ChildProcess
  private failure: string | undefined

  constructor() {
    this.child = spawn('/bin/sh', ['-c', script, watchdogName], { stdio: ['pipe', 'ignore', 'ignore'], detached: true })
    this.child.unref()
    this.child.on('error', (error) => (this.failure ??= `watchdog failed: ${error.message}`))
    this.child.on('exit', (code, signal) => (this.failure ??= `watchdog exited (${signal ?? `code ${code}`})`))
    this.child.stdin!.on('error', (error) => (this.failure ??= `watchdog pipe failed: ${error.message}`))
  }

  /** Why the watchdog cannot protect new runs, if it cannot. */
  get unavailable(): string | undefined {
    return this.failure
  }

  get pid(): number | undefined {
    return this.child.pid
  }

  add(pgid: number): void {
    this.child.stdin!.write(`+ ${pgid}\n`)
  }

  remove(pgid: number): void {
    if (!this.failure) this.child.stdin!.write(`- ${pgid}\n`)
  }

  close(): void {
    this.failure ??= 'closed'
    this.child.stdin!.end()
  }
}
