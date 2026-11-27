import { createHash } from 'node:crypto'
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { type LocalWorkspace, openWorkspace, type WorkspaceOptions } from '../../server/workspace'

const cleanups: (() => void)[] = []

export function cleanup(): void {
  for (const fn of cleanups.splice(0).reverse()) {
    try {
      fn()
    } catch {}
  }
}

/** A temporary base directory holding `project/` and `data/`; removed after the test. */
export function tempBase(): { base: string; project: string; data: string } {
  const base = mkdtempSync(join(tmpdir(), 'bangent-ws-'))
  cleanups.push(() => {
    restoreModes(base)
    rmSync(base, { recursive: true, force: true })
  })
  const project = join(base, 'project')
  mkdirSync(project)
  return { base, project, data: join(base, 'data') }
}

function restoreModes(dir: string): void {
  try {
    chmodSync(dir, 0o700)
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) restoreModes(join(dir, entry.name))
    }
  } catch {}
}

export async function open(data: string, options: Omit<WorkspaceOptions, 'dataDir'> = {}): Promise<LocalWorkspace> {
  const ws = await openWorkspace({ dataDir: data, ...options })
  cleanups.push(() => ws.close())
  return ws
}

export function write(root: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, content)
  }
}

/** Reads every file under `dir` (without following symlinks) into `{path: content}`; symlinks as `-> target`. */
export function snapshotTree(dir: string, skip: (path: string) => boolean = () => false): Record<string, string> {
  const out: Record<string, string> = {}
  const visit = (rel: string) => {
    for (const entry of readdirSync(join(dir, rel), { withFileTypes: true })) {
      const path = rel === '' ? entry.name : `${rel}/${entry.name}`
      if (skip(path)) continue
      const full = join(dir, path)
      if (entry.isDirectory()) {
        out[`${path}/`] = ''
        visit(path)
      } else if (entry.isSymbolicLink()) out[path] = `-> ${readlinkSync(full)}`
      else out[path] = readFileSync(full, 'utf8')
    }
  }
  visit('')
  return out
}

/** Hash of every path, type, mode, size and byte under `dir`, by a walk independent of the module. */
export function treeHash(dir: string): string {
  const hash = createHash('sha256')
  const visit = (rel: string) => {
    const names = readdirSync(join(dir, rel)).sort()
    for (const name of names) {
      const path = rel === '' ? name : `${rel}/${name}`
      const full = join(dir, path)
      const stat = lstatSync(full)
      hash.update(`${path}\0${stat.mode}\0${stat.size}\0${stat.mtimeMs}\0${stat.ino}\0`)
      if (stat.isDirectory()) visit(path)
      else if (stat.isSymbolicLink()) hash.update(readlinkSync(full))
      else hash.update(readFileSync(full))
    }
  }
  visit('')
  return hash.digest('hex')
}

/** A second, unrelated walk: GNU `find` for every entry's type, mode, size, inode and mtime, `sha256sum` for bytes. */
export function shellTreeHash(dir: string): string {
  const script = `set -o pipefail; cd "$1" && { LC_ALL=C find . -mindepth 1 -printf '%P %y %m %s %i %T@ %l\\n' | LC_ALL=C sort; LC_ALL=C find . -type f -print0 | LC_ALL=C sort -z | xargs -0 -r sha256sum; } | sha256sum`
  const result = Bun.spawnSync(['bash', '-c', script, 'hash', dir])
  if (result.exitCode !== 0) throw new Error(`shell tree hash failed: ${result.stderr.toString()}`)
  return result.stdout.toString().trim()
}

export type StoredEntry = { path: string; type: string; size: number; sha256?: string; blob?: { pack: number; offset: number } }

export function manifestEntries(data: string, workspace: string, seq: number): StoredEntry[] {
  return (JSON.parse(readFileSync(join(data, 'store', workspace, String(seq), 'manifest.json'), 'utf8')) as { entries: StoredEntry[] }).entries
}

/** `dev:ino` of every regular file under `dir`, without following symlinks. */
export function fileInodes(dir: string): Map<string, string> {
  const out = new Map<string, string>()
  const visit = (rel: string) => {
    for (const entry of readdirSync(join(dir, rel), { withFileTypes: true })) {
      const path = rel === '' ? entry.name : `${rel}/${entry.name}`
      if (entry.isDirectory()) visit(path)
      else if (entry.isFile()) {
        const stat = lstatSync(join(dir, path))
        out.set(`${stat.dev}:${stat.ino}`, path)
      }
    }
  }
  visit('')
  return out
}

/** Above the pack limit, so it is stored as its own file under `tree/`. */
export const largeFile = (fill: string) => Buffer.alloc(1536 * 1024, fill)

export function manifestPaths(data: string, workspace: string, seq: number): string[] {
  const manifest = JSON.parse(readFileSync(join(data, 'store', workspace, String(seq), 'manifest.json'), 'utf8')) as { entries: { path: string }[] }
  return manifest.entries.map((e) => e.path)
}

export function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  })
  if (result.exitCode !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr.toString()}`)
  return result.stdout.toString()
}

/** Snapshot directories and packs of a workspace, as `<seq>`, `<seq>.tmp` and `packs/<seq>`. */
export function storeEntries(data: string, workspace: string): string[] {
  const dir = join(data, 'store', workspace)
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return []
  }
  return names.flatMap((name) => (name === 'packs' ? readdirSync(join(dir, name)).map((p) => `packs/${p}`) : [name])).sort()
}

export const childScript = join(import.meta.dir, 'child.ts')

/** Runs the child fixture, which kills itself with SIGKILL at `point` (after `index` hits). */
export async function runChildUntilKilled(args: { data: string; project: string; op: string; point: string; index?: number; seq?: number; switchMode?: string; fail?: string }) {
  const proc = Bun.spawn(['bun', childScript, JSON.stringify(args)], { stdout: 'pipe', stderr: 'pipe' })
  const code = await proc.exited
  const stderr = await new Response(proc.stderr).text()
  return { code, signal: proc.signalCode, stderr }
}
