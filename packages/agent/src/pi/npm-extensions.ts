import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { PiExtension } from '@bangent/protocol'
import { AgentFileError } from './agent-dir'
import { isJsonObject } from '../settings/json'

const packagePattern = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/

export const isPackageName = (name: string): boolean => name.length <= 214 && packagePattern.test(name)

type InstalledExtension = PiExtension & { paths: Array<string> }

export function installedExtensions(npmDir: string): Array<InstalledExtension> {
  const manifestPath = join(npmDir, 'package.json')
  if (!existsSync(manifestPath)) {return []}
  let manifest: unknown
  try {manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))} catch {
    throw new AgentFileError(`Cannot read ${manifestPath}. Check that it is readable and contains valid JSON.`)
  }
  if (!isJsonObject(manifest) || (manifest.dependencies !== undefined && !isJsonObject(manifest.dependencies))) {
    throw new AgentFileError(`Fix the dependencies in ${manifestPath}.`)
  }
  return Object.keys(manifest.dependencies ?? {}).flatMap((name) => {
    if (!isPackageName(name)) {return []}
    const packageDir = join(npmDir, 'node_modules', name)
    let pkg: unknown
    try {pkg = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'))} catch {return []}
    if (!isJsonObject(pkg) || typeof pkg.version !== 'string' || !isJsonObject(pkg.pi)) {return []}
    const entries = pkg.pi.extensions
    const paths = (Array.isArray(entries) ? entries : [entries]).flatMap((entry) => {
      if (typeof entry !== 'string') {return []}
      const path = resolve(packageDir, entry)
      const fromPackage = relative(packageDir, path)
      if (!fromPackage || fromPackage === '..' || fromPackage.startsWith(`..${sep}`) || isAbsolute(fromPackage) || !existsSync(path)) {return []}
      return [path]
    })
    return paths.length ? [{ name, version: pkg.version, paths }] : []
  })
}

export const DEFAULT_NPM_TIMEOUT_MS = 120_000
const maxStderrBytes = 64 * 1024
const maxSummaryChars = 300

function stripControlChars(text: string): string {
  let out = ''
  for (const ch of text) {
    const code = ch.charCodeAt(0)
    if (code === 0x09 || code === 0x0a || (code >= 0x20 && code !== 0x7f)) {out += ch}
  }
  return out
}

function sanitizeLine(line: string): string {
  return stripControlChars(Bun.stripANSI(line))
    .replaceAll(/https?:\/\/[^/\s@]+:[^/\s@]+@/g, 'https://***@')
    .replaceAll(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer ***')
    .replaceAll(/\bnpm_[A-Za-z0-9_-]{8,}\b/g, '***')
    .trim()
}

/** Extracts concise, sanitized error lines from the tail of `npm`'s stderr. */
export function summarizeNpmStderr(raw: string): string {
  const lines = raw
    .split(/\r?\n/)
    .map(sanitizeLine)
    .filter((line) => line !== '' && !/^npm\s+(?:notice|warn)\b/i.test(line) && !/complete log of this run can be found in/i.test(line))
    .map((line) => line.replace(/^npm\s+(?:error|ERR!)\s*/i, '').trim())
    .filter((line) => line !== '')
  const tail = lines.slice(-3)
  const joined = tail.join('; ')
  if (joined.length <= maxSummaryChars) {return joined}
  return `…${joined.slice(-(maxSummaryChars - 1))}`
}

async function readTail(stream: ReadableStream<Uint8Array> | number | null | undefined, limit: number): Promise<string> {
  if (!stream || typeof stream === 'number') {return ''}
  const reader = stream.getReader()
  const chunks: Array<Uint8Array> = []
  let kept = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) {break}
      chunks.push(value)
      kept += value.byteLength
      while (kept > limit && chunks.length > 1) {
        const oldest = chunks.shift()
        if (!oldest) {break}
        kept -= oldest.byteLength
      }
    }
  } catch {
    // Ignore stream errors when the child process is terminated.
  } finally {
    reader.releaseLock()
  }
  const first = chunks[0]
  const merged = chunks.length === 1 && first ? first : Buffer.concat(chunks, kept)
  const slice = merged.byteLength > limit ? merged.subarray(merged.byteLength - limit) : merged
  return new TextDecoder().decode(slice)
}

function killProcessTree(child: Bun.Subprocess, signal: 'SIGTERM' | 'SIGKILL'): void {
  try {
    process.kill(-child.pid, signal)
  } catch {
    try {
      child.kill(signal)
    } catch {
      // Process may have already exited.
    }
  }
}

export interface RunNpmOptions {
  cwd: string
  env?: Record<string, string | undefined>
  timeoutMs?: number
  command?: string
}

/** Runs an npm subcommand with an explicit timeout and returns sanitized stderr summary on failure. */
export async function runNpm(args: Array<string>, { cwd, env, timeoutMs = DEFAULT_NPM_TIMEOUT_MS, command = 'npm' }: RunNpmOptions): Promise<void> {
  const child = Bun.spawn([command, ...args], {
    cwd,
    env: { PATH: env?.PATH ?? process.env.PATH ?? '', HOME: env?.HOME ?? process.env.HOME ?? '' },
    stdout: 'ignore',
    stderr: 'pipe',
    detached: true,
  })
  const stderrPromise = readTail(child.stderr, maxStderrBytes)
  let timedOut = false
  let hardKill: ReturnType<typeof setTimeout> | undefined
  const timer = setTimeout(() => {
    timedOut = true
    killProcessTree(child, 'SIGTERM')
    hardKill = setTimeout(() => killProcessTree(child, 'SIGKILL'), 2000)
    hardKill.unref()
  }, timeoutMs)
  timer.unref()
  let code: number
  try {
    code = await child.exited
  } finally {
    clearTimeout(timer)
    if (hardKill !== undefined) {clearTimeout(hardKill)}
  }
  const stderr = await stderrPromise
  const action = args[0] ?? 'command'
  if (timedOut) {
    const seconds = Math.max(1, Math.ceil(timeoutMs / 1000))
    const detail = summarizeNpmStderr(stderr)
    throw new AgentFileError(
      detail ? `npm ${action} timed out after ${seconds}s: ${detail}` : `npm ${action} timed out after ${seconds}s. Check npm registry access and try again.`,
    )
  }
  if (code !== 0) {
    const detail = summarizeNpmStderr(stderr)
    throw new AgentFileError(
      detail ? `npm ${action} failed: ${detail}` : `npm ${action} failed. Check the package name, npm registry access, and write permissions in ${cwd}.`,
    )
  }
}

export function packageExtensionPaths(agentDir: string): Array<string> {
  try {return installedExtensions(join(agentDir, 'npm')).flatMap(({ paths }) => paths)} catch (error) {
    if (error instanceof AgentFileError) {return []}
    throw error
  }
}
