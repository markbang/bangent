import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { SessionStore } from './session-store'

function findSessionFile(dir: string, piSessionId: string): string | undefined {
  if (!existsSync(dir)) {return undefined}
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile() && entry.name.endsWith(`_${piSessionId}.jsonl`)) {return join(entry.parentPath, entry.name)}
  }
  return undefined
}

/**
 * Sessions from before ADR 0013 ran Pi with a session directory of their own, in the main folder through a layer or in a folder
 * of their own. Each keeps its Pi session file and runs where it ran; changes left unapplied in a layer stay where they were.
 * Returns a line for the log, or undefined when there was nothing to adopt.
 */
export function adoptEarlierSessions({ store, dataDir, workspaceRoot }: { store: SessionStore; dataDir: string; workspaceRoot: string }): string | undefined {
  const earlier = store.withoutDirectory()
  if (earlier.length === 0) {return undefined}
  for (const { id, userId, piSessionId } of earlier) {
    const own = [userId && join(workspaceRoot, userId, id), join(workspaceRoot, id)].find((dir): dir is string => typeof dir === 'string' && existsSync(dir))
    const file = piSessionId === undefined ? undefined : findSessionFile(join(dataDir, 'pi', id, 'sessions'), piSessionId)
    store.adopt(id, own ?? workspaceRoot, file)
  }
  const layers = join(dataDir, 'layers')
  const left = existsSync(layers) && readdirSync(layers).some((name) => !name.startsWith('.') && existsSync(join(layers, name, 'upper')) && readdirSync(join(layers, name, 'upper')).length > 0)
  return `bangent: adopted ${earlier.length} earlier session(s); Pi now works in the project directly${left ? `, and changes never applied from earlier sessions are still under ${layers}/<session>/upper` : ''}.`
}
