import { maxFileChecks, messageSpan } from '@bangent/sdk'
import type { AgentMessage } from '@bangent/sdk'
import { warn } from '../warn'

/** The project-relative path `mention` names, or undefined when it cannot name a file the viewer opens. */
export function mentionedPath(mention: string, cwd: string): string | undefined {
  const path = mention.trim().replace(/:\d+(?::\d+)?(?:-\d+)?$/, '')
  if (!path || /\s/.test(path) || /^[a-z][a-z\d+.-]*:/i.test(path)) {return undefined}
  const relative = path.startsWith(cwd + '/') ? path.slice(cwd.length + 1) : path.replace(/^\.\//, '')
  return relative.startsWith('/') ? undefined : relative
}

export type PreviewSession = { cwd: string; base: number; messages: ReadonlyArray<AgentMessage> }

/** Compare Pi's path to the open file. Only the viewer supplies the path used for a read. */
function sameFile(cwd: string, path: string, argument: unknown) {
  if (typeof argument !== 'string') {return false}
  const file = argument.replace(/^@/, '')
  if (file.startsWith('~/')) {return false}
  const parts: Array<string> = []
  for (const part of (file.startsWith('/') ? file : `${cwd}/${file}`).split('/')) {
    if (part === '..') {parts.pop()}
    else if (part && part !== '.') {parts.push(part)}
  }
  return `/${parts.join('/')}` === `${cwd}/${path}`
}

/** Only results appended since the last render count. Older pages prepend without moving the absolute end. */
export function changedPreview({ cwd, base, messages }: PreviewSession, path: string, from: number) {
  let position = base
  for (let i = 0; i < messages.length; i++) {
    const result = messages[i]
    position += messageSpan(result)
    if (position <= from) {continue}
    if (result.role !== 'toolResult' || result.isError !== false || (result.toolName !== 'edit' && result.toolName !== 'write')) {continue}
    let j = i - 1
    while (messages[j]?.role === 'toolResult') {j--}
    const call = messages[j]
    if (call?.role === 'assistant' && call.content.some(block => block.type === 'toolCall' && block.id === result.toolCallId &&
      block.name === result.toolName && sameFile(cwd, path, block.arguments.path))) {return true}
  }
  return false
}

/** Which mentioned paths exist in the session's project, asked for in batches and re-asked when files may have changed. */
export class FileIndex {
  private readonly known = new Map<string, boolean>()
  private readonly queued = new Set<string>()
  private readonly pending = new Set<string>()
  private readonly listeners = new Set<() => void>()
  private scheduled = false
  private paused = false

  constructor(private readonly check: (paths: Array<string>) => Promise<Array<string>>) {}

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  has(path: string): boolean | undefined {
    return this.known.get(path)
  }

  setPaused(paused: boolean) {
    this.paused = paused
    if (!paused && this.queued.size) {this.schedule()}
  }

  ask(path: string): void {
    if (this.known.has(path) || this.queued.has(path) || this.pending.has(path)) {return}
    this.queued.add(path)
    this.schedule()
  }

  /** Asks again about every path that did not exist: a run may have written it since. */
  recheck(): void {
    for (const [path, exists] of this.known) {
      if (!exists) {this.queued.add(path)}
    }
    for (const path of this.pending) {this.queued.add(path)}
    if (this.queued.size) {this.schedule()}
  }

  private schedule() {
    if (this.scheduled) {return}
    this.scheduled = true
    queueMicrotask(() => {
      this.scheduled = false
      if (this.paused) {return}
      const paths = [...this.queued].filter(path => !this.pending.has(path))
      for (const path of paths) {
        this.queued.delete(path)
        this.pending.add(path)
      }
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
    } finally {
      for (const path of paths) {
        this.pending.delete(path)
        if (this.queued.has(path)) {this.schedule()}
      }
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
