import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, extname, join, relative, resolve, sep } from 'node:path'

export type Violation = { file: string; specifier: string; reason: string }

const sourceGlob = '**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}'
const clientRoots = ['apps/web/src', 'packages/ui/src', 'packages/sdk/src', 'packages/protocol/src']
const serverRoot = 'packages/server/src'
const serverEntry = 'apps/web/server.ts'
/** Code every client runs, web, desktop, mobile or CLI: at run time it imports only its own files and the protocol. */
const portableRoots = ['packages/protocol/src', 'packages/sdk/src']
const portablePackages = new Set(['@bangent/protocol'])

const real = (path: string) => (existsSync(path) ? realpathSync(path) : path)

function scanImports(path: string): Array<string> {
  const ext = extname(path)
  const loader = ext === '.tsx' ? 'tsx' : ext === '.jsx' ? 'jsx' : ext.endsWith('ts') ? 'ts' : 'js'
  const transpiler = new Bun.Transpiler({ loader })
  return transpiler.scanImports(readFileSync(path, 'utf8')).map((entry) => entry.path)
}

function resolveSpecifier(specifier: string, fromFile: string): string | undefined {
  try {
    return real(Bun.resolveSync(specifier, dirname(fromFile)))
  } catch {
    return specifier.startsWith('.') || specifier.startsWith('/') ? resolve(dirname(fromFile), specifier) : undefined
  }
}

function filesUnder(root: string, dir: string): Array<string> {
  const abs = join(root, dir)
  if (!existsSync(abs)) {return []}
  const files: Array<string> = []
  for (const file of new Bun.Glob(sourceGlob).scanSync({ cwd: abs, onlyFiles: true })) {
    if (!file.split('/').includes('node_modules')) {files.push(join(abs, file))}
  }
  return files
}

/** Client code must not import server modules; the protocol and SDK import nothing else at run time. */
export function checkServerBoundary(root: string = resolve(import.meta.dir, '..')): Array<Violation> {
  root = real(root)
  const agentDir = join(root, 'packages/agent/src')
  const backendDirs = [serverRoot, 'packages/agent/src', 'packages/internal/src', 'packages/sandbox/src'].map((dir) => join(root, dir))
  const serverEntryPath = join(root, serverEntry)
  const isServerModule = (path: string) =>
    backendDirs.some((dir) => path === dir || path.startsWith(dir + sep)) || path.replace(/\.ts$/, '') === serverEntryPath.replace(/\.ts$/, '')
  const rel = (path: string) => relative(root, path).split(sep).join('/')
  const violations: Array<Violation> = []

  const clientFiles = clientRoots.flatMap((dir) => filesUnder(root, dir))

  for (const file of clientFiles) {
    for (const specifier of scanImports(file)) {
      const target = resolveSpecifier(specifier, file)
      if (target && isServerModule(target)) {
        violations.push({
          file: rel(file),
          specifier,
          reason: `resolves to server-only ${rel(target)}; call the API over /api instead, or move shared code out of ${serverRoot}/`,
        })
      }
    }
  }

  for (const file of filesUnder(root, serverRoot)) {
    for (const specifier of scanImports(file)) {
      if (resolveSpecifier(specifier, file)?.startsWith(agentDir + sep) || specifier.startsWith('@earendil-works/pi-')) {
        violations.push({ file: rel(file), specifier, reason: 'the API must reach the agent over HTTP; only the agent runs Pi' })
      }
    }
  }

  const portableDirs = portableRoots.map((dir) => join(root, dir))
  const isPortable = (path: string) => portableDirs.some((dir) => path.startsWith(dir + sep))
  for (const file of portableRoots.flatMap((dir) => filesUnder(root, dir))) {
    for (const specifier of scanImports(file)) {
      const relative = specifier.startsWith('.')
      if (relative ? isPortable(resolve(dirname(file), specifier)) : portablePackages.has(specifier)) {continue}
      violations.push({
        file: rel(file),
        specifier,
        reason: `the protocol and SDK run in every client; at run time they import only ${portableRoots.join(', ')} and ${[...portablePackages].join(', ')}`,
      })
    }
  }

  return violations
}

if (import.meta.main) {
  const violations = checkServerBoundary()
  if (violations.length > 0) {
    process.stderr.write(`server boundary: ${violations.length} violation(s)\n`)
    for (const { file, specifier, reason } of violations) {
      process.stderr.write(`  ${file}: import "${specifier}" ${reason}\n`)
    }
    process.exit(1)
  }
}
