import type { CatalogModel, ModelRef } from '@bangent/protocol'
import { join } from 'node:path'
import { makePiState, piEnv, piNoDiscovery, resolveNode, resolvePiCli } from './host'
import { PiRpc, PiRpcError } from './rpc'

export type PiModelRef = ModelRef

/** What Pi makes of its agent directory: the model a new session starts on, the models it can use, and its own warnings. */
export type PiProbe = { model?: PiModelRef; models: CatalogModel[]; warnings: string[] }

const encoder = new TextEncoder()

function refOf(value: unknown): PiModelRef | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const { provider, id } = value as Record<string, unknown>
  if (typeof provider !== 'string' || typeof id !== 'string' || provider === 'unknown' || provider === '' || id === '') return undefined
  return { provider, id }
}

function catalogEntry(value: unknown): CatalogModel[] {
  const ref = refOf(value)
  if (!ref) return []
  const { name, contextWindow } = value as Record<string, unknown>
  return [{
    ...ref,
    ...(typeof name === 'string' && name.trim() !== '' && name !== ref.id && { name }),
    ...(typeof contextWindow === 'number' && Number.isSafeInteger(contextWindow) && contextWindow > 0 && { contextWindow }),
  }]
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

/**
 * Starts Pi on `agentDir` with the environment a chat's Pi gets (private state in `stateDir`), no tools, no session and no
 * network (`--offline`); asks `get_state` and `get_available_models`, and ends it. Pi 1.6.1 reports a broken `models.json`
 * entry only in `--list-models`, so that runs beside it for its warnings. Runs no command and no model. With `cwd`, Pi runs
 * there trusting the project's settings, as a chat's Pi does, so a project's `.pi/settings.json` counts.
 */
export async function probePi({ agentDir, stateDir, cwd, timeoutMs = 20_000 }: { agentDir: string; stateDir: string; cwd?: string; timeoutMs?: number }): Promise<PiProbe> {
  makePiState(stateDir)
  const flags = cwd === undefined ? piNoDiscovery : piNoDiscovery.map((flag) => (flag === '--no-approve' ? '--approve' : flag))
  const at = cwd ?? join(stateDir, 'tmp')
  const argv = [resolveNode(), resolvePiCli(), '--mode', 'rpc', '--offline', '--no-session', ...flags]
  const env = Object.fromEntries(Object.entries({ ...process.env, ...piEnv(stateDir, agentDir, { extensions: [], offline: true }) }).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
  const listing = Bun.spawn([argv[0]!, argv[1]!, '--list-models', '--offline', ...flags], { cwd: at, env, stdin: 'ignore', stdout: 'ignore', stderr: 'pipe' })
  const listed = new Response(listing.stderr).text()
  const listingKiller = setTimeout(() => listing.kill('SIGKILL'), timeoutMs)
  void listing.exited.then(() => clearTimeout(listingKiller))
  const proc = Bun.spawn(argv, {
    cwd: at,
    env,
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const rpc = new PiRpc((line) => {
    proc.stdin.write(line)
    proc.stdin.flush()
  })
  const stderr = new Response(proc.stderr).text()
  const pump = (async () => {
    const decoder = new TextDecoder()
    let buffer = ''
    for await (const chunk of proc.stdout as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true })
      for (let at = buffer.indexOf('\n'); at !== -1; at = buffer.indexOf('\n')) {
        const line = buffer.slice(0, at)
        buffer = buffer.slice(at + 1)
        if (line.trim() !== '') rpc.receive(encoder.encode(line))
      }
    }
    rpc.close(new PiRpcError('closed', `Pi exited with ${await proc.exited} before it answered`))
  })()
  const killer = setTimeout(() => proc.kill('SIGKILL'), timeoutMs)
  try {
    const state = await rpc.state()
    const available = (await rpc.request({ type: 'get_available_models' })).data as { models?: unknown[] } | undefined
    const models = (available?.models ?? []).flatMap(catalogEntry)
    proc.stdin.end()
    await proc.exited
    const model = refOf(state.model)
    await listing.exited
    return { ...(model && { model }), models, warnings: modelsWarnings(`${await stderr}\n${await listed}`).slice(0, 1) }
  } catch (error) {
    proc.kill('SIGKILL')
    listing.kill('SIGKILL')
    await Promise.all([proc.exited, listing.exited])
    const reason = error instanceof Error ? error.message : String(error)
    const detail = (await stderr).trim().split('\n').at(-1)
    throw new Error(detail ? `${reason}: ${detail}` : reason)
  } finally {
    clearTimeout(killer)
    await pump.catch(() => {})
  }
}
