import { maxFileChecks } from '@bangent/sdk'
import { warn } from '../warn'

/** The project-relative path `mention` names, or undefined when it cannot name a file the viewer opens. */
export function mentionedPath(mention: string, cwd: string): string | undefined {
  const path = mention.trim().replace(/:\d+(?::\d+)?(?:-\d+)?$/, '')
  if (!path || /\s/.test(path) || /^[a-z][a-z\d+.-]*:/i.test(path)) {return undefined}
  const relative = path.startsWith(cwd + '/') ? path.slice(cwd.length + 1) : path.replace(/^\.\//, '')
  return relative.startsWith('/') ? undefined : relative
}

/** Which mentioned paths exist in the session's project, asked for in batches and re-asked when files may have changed. */
export class FileIndex {
  private readonly known = new Map<string, boolean>()
  private readonly queued = new Set<string>()
  private readonly listeners = new Set<() => void>()
  private scheduled = false

  constructor(private readonly check: (paths: Array<string>) => Promise<Array<string>>) {}

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  has(path: string): boolean | undefined {
    return this.known.get(path)
  }

  ask(path: string): void {
    if (this.known.has(path) || this.queued.has(path)) {return}
    this.queued.add(path)
    this.schedule()
  }

  /** Asks again about every path that did not exist: a run may have written it since. */
  recheck(): void {
    for (const [path, exists] of this.known) {
      if (!exists) {this.queued.add(path)}
    }
    if (this.queued.size) {this.schedule()}
  }

  private schedule() {
    if (this.scheduled) {return}
    this.scheduled = true
    queueMicrotask(() => {
      this.scheduled = false
      const paths = [...this.queued]
      this.queued.clear()
      for (let start = 0; start < paths.length; start += maxFileChecks) {void this.flush(paths.slice(start, start + maxFileChecks))}
    })
  }

  private async flush(paths: Array<string>) {
    let found: Set<string>
    try {
      found = new Set(await this.check(paths))
    } catch (error) {
      warn('Checking mentioned files failed', error)
      return
    }
    let changed = false
    for (const path of paths) {
      const exists = found.has(path)
      if (this.known.get(path) !== exists) {changed = true}
      this.known.set(path, exists)
    }
    if (changed) {
      for (const listener of this.listeners) {listener()}
    }
  }
}
