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

export function packageExtensionPaths(agentDir: string): Array<string> {
  try {return installedExtensions(join(agentDir, 'npm')).flatMap(({ paths }) => paths)} catch (error) {
    if (error instanceof AgentFileError) {return []}
    throw error
  }
}
