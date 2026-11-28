import { createHash } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, errnoOf, WorkspaceError } from './errors'
import type { ExclusionPolicy } from './types'

export const defaultExclude: readonly string[] = ['node_modules', 'dist', 'build', 'out', '.cache']

export const configPath = '.bangent/checkpoint.json'

/** The compiled form of an ExclusionPolicy, used by the walker. The `.git` rule is applied separately. */
export type CompiledPolicy = {
  policy: ExclusionPolicy
  names: ReadonlySet<string>
  paths: ReadonlySet<string>
}

export function compilePolicy(policy: ExclusionPolicy): CompiledPolicy {
  const names = new Set<string>()
  const paths = new Set<string>()
  for (const entry of policy.exclude) (entry.includes('/') ? paths : names).add(entry)
  return { policy, names, paths }
}

/** Reads `<root>/.bangent/checkpoint.json` from the live tree; a broken file fails, it never falls back. */
export function readPolicy(root: string): CompiledPolicy {
  const file = join(root, configPath)
  let bytes: Buffer
  try {
    const stat = lstatSync(file)
    if (!stat.isFile()) invalid(`${configPath} must be a regular file`)
    bytes = readFileSync(file)
  } catch (error) {
    if (error instanceof WorkspaceError) throw error
    if (errnoOf(error) === 'ENOENT' || errnoOf(error) === 'ENOTDIR') {
      return compilePolicy({ source: 'default', exclude: [...defaultExclude], respectGitignore: true })
    }
    invalid(`cannot read ${configPath}: ${describe(error)}`)
  }
  return compilePolicy(parseConfig(bytes))
}

export function parseConfig(bytes: Buffer): ExclusionPolicy {
  let value: unknown
  try {
    value = JSON.parse(bytes.toString('utf8'))
  } catch (error) {
    invalid(`${configPath} is not valid JSON: ${describe(error)}`)
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) invalid(`${configPath} must be a JSON object`)
  const record = value as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (key !== 'exclude' && key !== 'respectGitignore') invalid(`unknown key "${key}" in ${configPath}; allowed: exclude, respectGitignore`)
  }
  let exclude: string[] = [...defaultExclude]
  if ('exclude' in record) {
    const raw = record.exclude
    if (!Array.isArray(raw)) invalid(`"exclude" in ${configPath} must be an array of strings`)
    exclude = raw.map((entry, index) => validateEntry(entry, index))
  }
  let respectGitignore = true
  if ('respectGitignore' in record) {
    if (typeof record.respectGitignore !== 'boolean') invalid(`"respectGitignore" in ${configPath} must be true or false`)
    respectGitignore = record.respectGitignore
  }
  const effective = [...new Set(exclude)].filter((entry) => entry.split('/').at(-1) !== '.git')
  return {
    source: 'config',
    exclude: effective,
    respectGitignore,
    configSha256: createHash('sha256').update(bytes).digest('hex'),
  }
}

function validateEntry(entry: unknown, index: number): string {
  const where = `"exclude"[${index}] in ${configPath}`
  if (typeof entry !== 'string') invalid(`${where} must be a string`)
  if (entry === '') invalid(`${where} is empty`)
  if (entry.startsWith('/')) invalid(`${where} "${entry}" must be relative to the project root, without a leading /`)
  if (/[*?[\]\\\0]/.test(entry)) invalid(`${where} "${entry}" contains a glob or escape character; list names or exact paths`)
  for (const segment of entry.split('/')) {
    if (segment === '') invalid(`${where} "${entry}" has an empty path segment`)
    if (segment === '.' || segment === '..') invalid(`${where} "${entry}" has a "${segment}" segment`)
  }
  return entry
}

function invalid(reason: string): never {
  throw new WorkspaceError('checkpoint_config_invalid', reason)
}
