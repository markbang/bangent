import type { ModelRef } from '@bangent/protocol'
import { resolveNode, resolvePiCli } from './cli'
import { spawnPi } from './process'

/** What Pi makes of its agent directory: the model a new session starts on, the models it can use, and its own warnings. */
export type PiProbe = { model?: ModelRef; models: ModelRef[]; warnings: string[] }

function refOf(value: unknown): ModelRef | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const { provider, id } = value as Record<string, unknown>
  if (typeof provider !== 'string' || typeof id !== 'string' || provider === 'unknown' || provider === '' || id === '') return undefined
  return { provider, id }
}

/**
 * Pi's own complaints about `models.json` (Pi 1.6.1 writes `Warning: errors loading models.json:`, the errors, then `File: <path>`).
 * Other stderr lines are left out: they name paths and hints, not problems. For a file that is not JSON, Node's parse error
 * quotes the file, so callers use these only when the file parsed.
 */
export function modelsWarnings(stderr: string): string[] {
  const marker = 'errors loading models.json:'
  const at = stderr.indexOf(marker)
  if (at === -1) return []
  const lines: string[] = []
  for (const line of stderr.slice(at + marker.length).split('\n')) {
    const text = line.trim()
    if (text.startsWith('File:') || text.startsWith('Warning:')) break
    if (text !== '') lines.push(text)
  }
  return lines.length === 0 ? [] : [`models.json: ${lines.join(' ')}`]
}

/** Pi without tools, resources or a session: it only answers questions about its configuration. */
const configOnly = ['--offline', '--no-session', '--no-builtin-tools', '--no-skills', '--no-prompt-templates', '--no-themes', '--no-mcp', '--no-approve'] as const

/**
 * Starts Pi in `cwd` with the arguments and environment a session gets, but no tools, resources, session or network; asks
 * `get_state` and `get_available_models`, and ends it. Pi 1.6.1 reports a broken `models.json` entry only in `--list-models`,
 * so that runs beside it for its warnings.
 */
export async function probePi({ cwd, args, env, timeoutMs = 20_000 }: { cwd: string; args: readonly string[]; env: Record<string, string>; timeoutMs?: number }): Promise<PiProbe> {
  const listing = Bun.spawn([resolveNode(), resolvePiCli(), '--list-models', ...configOnly, ...args], { cwd, env, stdin: 'ignore', stdout: 'ignore', stderr: 'pipe' })
  const listed = new Response(listing.stderr).text()
  const listingKiller = setTimeout(() => listing.kill('SIGKILL'), timeoutMs)
  const pi = spawnPi({ cwd, args: [...configOnly, ...args], env, onRecord: () => {} })
  try {
    const state = await pi.rpc.request<{ model?: unknown }>({ type: 'get_state' }, { timeoutMs })
    const available = await pi.rpc.request<{ models?: unknown[] }>({ type: 'get_available_models' }, { timeoutMs })
    const models = (available.models ?? []).flatMap((model) => refOf(model) ?? [])
    const model = refOf(state.model)
    await listing.exited
    return { ...(model && { model }), models, warnings: modelsWarnings(`${pi.stderr()}\n${await listed}`).slice(0, 1) }
  } catch (error) {
    listing.kill('SIGKILL')
    const reason = error instanceof Error ? error.message : String(error)
    const detail = pi.stderr().trim().split('\n').at(-1)
    throw new Error(detail && !reason.includes(detail) ? `${reason}: ${detail}` : reason)
  } finally {
    clearTimeout(listingKiller)
    await pi.close(2_000)
  }
}
