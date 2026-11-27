import { lstatSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, errnoOf, WorkspaceError } from './errors'
import { ensureParent, fileId, lexists, pruneEmptyDirs, removeTreeExceptGit } from './fs-util'
import { exchangePaths } from './native'
import type { RewindIntent, RewindPhase, WorkspaceStore } from './store'
import { setMtime } from './snapshot'
import type { HistoryEntry } from './types'

export type RewindHook = (phase: Exclude<RewindPhase, 'committed'> | 'moved-back' | 'before-commit' | 'rolling-back', index?: number) => Promise<void> | void

type Context = { store: WorkspaceStore; hook: RewindHook; switchMode: 'exchange' | 'two-step' }

/** Pre-check (§5.4 step 4): every parent of a carry path that exists in staging must be a directory. */
export function findCarryConflict(staging: string, carryList: readonly string[]): string | undefined {
  for (const path of carryList) {
    const parts = path.split('/')
    for (let i = 1; i < parts.length; i++) {
      const prefix = parts.slice(0, i).join('/')
      let stat
      try {
        stat = lstatSync(join(staging, prefix))
      } catch {
        break
      }
      if (!stat.isDirectory()) return `${path} (blocked by ${prefix})`
    }
    if (lexists(join(staging, path))) return path
  }
  return undefined
}

/**
 * Runs §5.4 steps 5–9 for a staged tree. Returns the `rewind` entry, or rejects with the project tree exactly
 * as it was before the call: a live failure at any phase, before or after the switch, is rolled back.
 */
export async function runSwitch(ctx: Context, intent: RewindIntent): Promise<HistoryEntry> {
  const { store, hook } = ctx
  const save = (phase: RewindPhase) => {
    intent.phase = phase
    store.saveIntent(intent)
  }

  save('staged')
  try {
    await hook('staged')
    save('carrying')
    mkdirSync(intent.carry, { mode: 0o700 })
    let index = 0
    for (const path of intent.carryList) {
      const to = join(intent.carry, path)
      ensureParent(to, 0o700)
      try {
        renameSync(join(intent.root, path), to)
      } catch (error) {
        if (errnoOf(error) !== 'ENOENT') throw error
      }
      await hook('carrying', ++index)
    }

    save('carried')
    await hook('carried')
    const exchanged = ctx.switchMode === 'exchange' && (await exchangePaths(intent.root, intent.staging))
    if (!exchanged) {
      renameSync(intent.root, intent.old)
      save('moved-old')
      await hook('moved-old')
      renameSync(intent.staging, intent.root)
    }

    save('switched')
    await hook('switched')
    const left = await moveCarried(intent, (index) => hook('moved-back', index))
    if (left.length > 0) throw new Error(`the new tree already has ${left.join(', ')}`)
    applyDirTimes(intent.root, intent.dirTimes.new)
    await hook('before-commit')
  } catch (error) {
    throw await rollBackLive(ctx, intent, error)
  }

  const entry = commit(ctx, intent)
  finishCommitted(ctx, intent)
  return entry
}

const failureCode = (phase: RewindPhase) =>
  phase === 'staged' || phase === 'carrying' ? 'carry_failed' : phase === 'carried' || phase === 'moved-old' ? 'switch_failed' : 'rewind_failed'

async function rollBackLive(ctx: Context, intent: RewindIntent, error: unknown): Promise<WorkspaceError> {
  const phase = intent.phase
  try {
    intent.rollingBack = true
    ctx.store.saveIntent(intent)
    await ctx.hook('rolling-back')
    await rollBackAll(ctx, intent)
  } catch (rollbackError) {
    return new WorkspaceError(
      'rewind_incomplete',
      `the rewind failed at ${phase} (${describe(error)}) and rolling it back failed (${describe(rollbackError)}); the next start rolls it back`,
      { cause: rollbackError },
    )
  }
  return new WorkspaceError(failureCode(phase), `the rewind failed at ${phase}: ${describe(error)}; the project is unchanged`, { cause: error })
}

/**
 * §9.2 step 4, at startup only: a dead process cannot report failure, so a rewind whose new tree is already at
 * the root is rolled forward. A rewind that a live call had started to roll back is rolled back.
 */
export async function resolveIntent(ctx: Context, intent: RewindIntent): Promise<'rolled-back' | 'rolled-forward'> {
  if (intent.phase === 'committed') {
    finishCommitted(ctx, intent, true)
    return 'rolled-forward'
  }
  if (intent.rollingBack) {
    await rollBackAll(ctx, intent)
    return 'rolled-back'
  }
  const rootId = fileId(intent.root)
  if (rootId === undefined && intent.phase === 'moved-old' && lexists(intent.staging)) renameSync(intent.staging, intent.root)
  if (fileId(intent.root) === intent.stagingId) {
    const left = await moveCarried(intent)
    if (left.length > 0) {
      throw new WorkspaceError('rewind_incomplete', `carried paths remain in ${intent.carry} because the new tree already has ${left.join(', ')}; nothing was deleted`)
    }
    applyDirTimes(intent.root, intent.dirTimes.new)
    commit(ctx, intent)
    finishCommitted(ctx, intent, true)
    return 'rolled-forward'
  }
  await rollBackAll(ctx, intent)
  return 'rolled-back'
}

/** Brings the old tree back to the root from any phase, then restores every carried path into it. */
async function rollBackAll(ctx: Context, intent: RewindIntent): Promise<void> {
  const rootId = fileId(intent.root)
  if (rootId === intent.stagingId) {
    for (const path of intent.carryList) {
      const from = join(intent.root, path)
      const to = join(intent.carry, path)
      if (!lexists(from) || lexists(to)) continue
      ensureParent(to, 0o700)
      renameSync(from, to)
    }
    if (lexists(intent.old)) {
      renameSync(intent.root, intent.staging)
      renameSync(intent.old, intent.root)
    } else if (!(await exchangePaths(intent.root, intent.staging))) {
      throw new Error(`could not swap ${intent.root} back with ${intent.staging}`)
    }
  } else if (rootId === undefined) {
    if (!lexists(intent.old)) throw new Error(`${intent.root} is missing and ${intent.old} does not exist`)
    renameSync(intent.old, intent.root)
  }
  await rollBack(ctx, intent)
}

async function moveCarried(intent: RewindIntent, onMoved?: (index: number) => Promise<void> | void): Promise<string[]> {
  const left: string[] = []
  let index = 0
  for (const path of intent.carryList) {
    const from = join(intent.carry, path)
    if (!lexists(from)) continue
    const to = join(intent.root, path)
    if (lexists(to)) {
      left.push(path)
      continue
    }
    ensureParent(to)
    renameSync(from, to)
    if (onMoved) await onMoved(++index)
  }
  return left
}

/** The old tree is at the root: carried paths go back into it and every trace of the rewind is removed. */
async function rollBack(ctx: Context, intent: RewindIntent): Promise<void> {
  const left = await moveCarried(intent)
  applyDirTimes(intent.root, intent.dirTimes.old)
  if (left.length > 0) {
    throw new WorkspaceError('rewind_incomplete', `carried paths remain in ${intent.carry} because the project already has ${left.join(', ')}; nothing was deleted`)
  }
  if (lexists(intent.staging)) removeTreeExceptGit(intent.staging)
  if (!pruneEmptyDirs(intent.carry)) throw new WorkspaceError('rewind_incomplete', `${intent.carry} is not empty; nothing was deleted`)
  rmSync(intent.before.dir, { recursive: true, force: true })
  ctx.store.dropIntent(intent.workspace)
}

/** One transaction: the `before-rewind` checkpoint row, the `rewind` row and the intent marked committed. */
function commit(ctx: Context, intent: RewindIntent): HistoryEntry {
  const entry: HistoryEntry = {
    ...intent.entry,
    durationMs: Math.round(Date.now() - intent.startedAt),
    createdAt: new Date().toISOString(),
  }
  intent.phase = 'committed'
  ctx.store.commitRewind(intent.before.entry, entry, intent)
  return entry
}

/** After the commit: deletes the old tree and the empty carry directory, then the intent. */
export function finishCommitted(ctx: Pick<Context, 'store'>, intent: RewindIntent, strict = false): boolean {
  try {
    const oldTree = lexists(intent.old) ? intent.old : lexists(intent.staging) && fileId(intent.staging) !== intent.stagingId ? intent.staging : undefined
    if (oldTree) {
      const kept = removeTreeExceptGit(oldTree)
      if (kept.length > 0) console.error(`workspace ${intent.workspace}: kept ${kept.join(', ')} in the old tree instead of deleting a .git`)
    }
    if (!pruneEmptyDirs(intent.carry)) throw new Error(`${intent.carry} is not empty; nothing was deleted`)
    ctx.store.dropIntent(intent.workspace)
    return true
  } catch (error) {
    if (strict) throw error
    console.error(`workspace ${intent.workspace}: rewind ${intent.seq} committed, cleanup deferred: ${describe(error)}`)
    return false
  }
}

/** Directories whose mtime a carry move changes: the root and each carry path's parent. */
export function carryParents(carryList: readonly string[]): string[] {
  const parents = new Set([''])
  for (const path of carryList) {
    const slash = path.lastIndexOf('/')
    if (slash !== -1) parents.add(path.slice(0, slash))
  }
  return [...parents]
}

function applyDirTimes(root: string, times: Record<string, string>): void {
  for (const [path, mtimeNs] of Object.entries(times)) {
    try {
      setMtime(path === '' ? root : join(root, path), mtimeNs)
    } catch {}
  }
}

export const siblingPaths = (root: string, seq: number) => {
  const parent = dirname(root)
  const name = root.slice(parent.length + 1)
  return {
    staging: join(parent, `.${name}.rewind-${seq}`),
    old: join(parent, `.${name}.old-${seq}`),
    carry: join(parent, `.${name}.carry-${seq}`),
  }
}
