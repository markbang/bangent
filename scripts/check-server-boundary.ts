import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, extname, join, relative, resolve, sep } from 'node:path'

export type Violation = { file: string; specifier: string; reason: string }

const sourceGlob = '**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}'
const clientRoots = ['apps/web/src', 'packages/ui/src', 'packages/sdk/src', 'packages/protocol/src']
const serverRoot = 'packages/server/src'
const serverEntry = 'apps/web/server.ts'
const e2bProvider = 'packages/server/src/chat/e2b-provider.ts'
/** Code every client runs, web, desktop, mobile or CLI: at run time it imports only its own files and the protocol. */
const portableRoots = ['packages/protocol/src', 'packages/sdk/src']
const portablePackages = new Set(['@bangent/protocol'])

const isE2b = (specifier: string) => specifier === 'e2b' || specifier.startsWith('e2b/') || specifier.startsWith('@e2b/')

const real = (path: string) => (existsSync(path) ? realpathSync(path) : path)

function scanImports(path: string): string[] {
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

function filesUnder(root: string, dir: string): string[] {
  const abs = join(root, dir)
  if (!existsSync(abs)) return []
  return [...new Bun.Glob(sourceGlob).scanSync({ cwd: abs, onlyFiles: true })]
    .filter((file) => !file.split('/').includes('node_modules'))
    .map((file) => join(abs, file))
}

/** Client code must not import server modules; the protocol and SDK import nothing else at run time; only the E2B provider may import the E2B SDK. */
export function checkServerBoundary(root: string = resolve(import.meta.dir, '..')): Violation[] {
  root = real(root)
  const serverDir = join(root, serverRoot)
  const serverEntryPath = join(root, serverEntry)
  const isServerModule = (path: string) =>
    path === serverDir || path.startsWith(serverDir + sep) || path.replace(/\.ts$/, '') === serverEntryPath.replace(/\.ts$/, '')
  const rel = (path: string) => relative(root, path).split(sep).join('/')
  const violations: Violation[] = []

  const clientFiles = clientRoots.flatMap((dir) => filesUnder(root, dir))
  const serverFiles = [...filesUnder(root, serverRoot), ...(existsSync(serverEntryPath) ? [serverEntryPath] : [])]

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

  const portableDirs = portableRoots.map((dir) => join(root, dir))
  const isPortable = (path: string) => portableDirs.some((dir) => path.startsWith(dir + sep))
  for (const file of portableRoots.flatMap((dir) => filesUnder(root, dir))) {
    for (const specifier of scanImports(file)) {
      const relative = specifier.startsWith('.')
      if (relative ? isPortable(resolve(dirname(file), specifier)) : portablePackages.has(specifier)) continue
      violations.push({
        file: rel(file),
        specifier,
        reason: `the protocol and SDK run in every client; at run time they import only ${portableRoots.join(', ')} and ${[...portablePackages].join(', ')}`,
      })
    }
  }

  for (const file of [...clientFiles, ...serverFiles]) {
    if (rel(file) === e2bProvider) continue
    for (const specifier of scanImports(file)) {
      if (isE2b(specifier)) {
        violations.push({
          file: rel(file),
          specifier,
          reason: `only ${e2bProvider} may import the E2B SDK; go through the SandboxProvider interface`,
        })
      }
    }
  }

  return violations
}

if (import.meta.main) {
  const violations = checkServerBoundary()
  if (violations.length > 0) {
    console.error(`server boundary: ${violations.length} violation(s)`)
    for (const { file, specifier, reason } of violations) console.error(`  ${file}: import "${specifier}" ${reason}`)
    process.exit(1)
  }
}
