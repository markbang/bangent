import { isAbsolute, resolve, sep } from 'node:path'
import { localFs, readLocal, type SandboxClient } from '@bangent/sandbox'
import {
  type BashOperations,
  createBashToolDefinition,
  createEditToolDefinition,
  createFindToolDefinition,
  createGrepToolDefinition,
  createLsToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
  type EditOperations,
  type LsOperations,
  type ReadOperations,
  type ToolDefinition,
  type WriteOperations,
} from '@earendil-works/pi-coding-agent'

/**
 * Where Pi's tools act when the server runs beside a sandbox (ADR 0019). Every path is the sandbox's, except `privateDir` (the
 * platform's agent directory): the sandbox cannot see it, so `read`, `write`, `edit`, `ls`, `grep` and `find` work on it in the
 * server, and no command runs there.
 */
export type Sandbox = { client: SandboxClient; privateDir: string }

const within = (dir: string, path: string) => path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep)

/** The fs side of a tool: the server's own filesystem for private paths, the sandbox's for every other. */
function router({ client, privateDir }: Sandbox) {
  const root = resolve(privateDir)
  const local = (path: string) => within(root, resolve(path))
  return {
    local,
    read: (path: string) => (local(path) ? readLocal(path) : client.readFile(path)),
    fs: ((request: Parameters<SandboxClient['fs']>[0]) => (local(request.path) ? localFs(request) : client.fs(request))) as SandboxClient['fs'],
  }
}

/**
 * Commands of the bash tool and of `!`: in the sandbox, with only Pi's `PI_*` session variables added to its environment. The
 * server's own environment, keys included, never crosses.
 */
export function sandboxBashOperations(sandbox: Sandbox): BashOperations {
  const { local } = router(sandbox)
  return {
    exec: async (command, cwd, { onData, signal, timeout, env }) => {
      if (local(cwd)) {
        throw new Error(`Commands run in the sandbox, which cannot see ${cwd}. Use read, edit and write for the files here.`)
      }
      const sessionEnv = Object.fromEntries(Object.entries(env ?? {}).filter((entry): entry is [string, string] => entry[0].startsWith('PI_') && entry[1] !== undefined))
      return sandbox.client.exec({ command, cwd, ...(timeout !== undefined && { timeout }), env: sessionEnv }, { onData, ...(signal && { signal }) })
    },
  }
}

export interface SandboxToolsOptions {
  cwd: string
  /** `shellCommandPrefix` from Pi's settings, applied before the command leaves the server, as the CLI applies it. */
  commandPrefix?: string
  /** `images.autoResize` from Pi's settings. */
  autoResizeImages?: boolean
}

/** Pi's built-in tools with their work moved to the sandbox; names, schemas, prompts and results are Pi's own. */
export function sandboxTools(sandbox: Sandbox, { cwd, commandPrefix, autoResizeImages }: SandboxToolsOptions): ToolDefinition<any, any>[] {
  const route = router(sandbox)
  const readOps: ReadOperations = {
    readFile: route.read,
    access: async (path) => {
      await route.fs({ op: 'access', path })
    },
    detectImageMimeType: (path) => route.fs({ op: 'mime', path }),
  }
  const writeOps: WriteOperations = {
    writeFile: async (path, content) => {
      await route.fs({ op: 'write', path, content })
    },
    mkdir: async (path) => {
      await route.fs({ op: 'mkdir', path })
    },
  }
  const editOps: EditOperations = {
    readFile: route.read,
    writeFile: writeOps.writeFile,
    access: async (path) => {
      await route.fs({ op: 'access', path, write: true })
    },
  }
  const lsOps: LsOperations = {
    exists: (path) => route.fs({ op: 'exists', path }),
    stat: async (path) => {
      const { directory } = await route.fs({ op: 'stat', path })
      return { isDirectory: () => directory }
    },
    readdir: (path) => route.fs({ op: 'readdir', path }),
  }

  /** Pi's grep and find spawn ripgrep and fd: they run whole in the sandbox, or here for private paths. */
  const remoteSearch = (definition: ToolDefinition<any, any>, name: 'grep' | 'find'): ToolDefinition<any, any> => ({
    ...definition,
    defaultActive: false,
    async execute(id, params: { path?: unknown }, signal, onUpdate, ctx) {
      const path = typeof params?.path === 'string' && params.path !== '' ? params.path : '.'
      const target = isAbsolute(path) ? path : resolve(cwd, path)
      if (route.local(target)) return definition.execute(id, params, signal, onUpdate, ctx)
      return (await sandbox.client.tool(name, cwd, params, signal)) as Awaited<ReturnType<typeof definition.execute>>
    },
  })

  return [
    createReadToolDefinition(cwd, { operations: readOps, ...(autoResizeImages !== undefined && { autoResizeImages }) }),
    createWriteToolDefinition(cwd, { operations: writeOps }),
    createEditToolDefinition(cwd, { operations: editOps }),
    createBashToolDefinition(cwd, { operations: sandboxBashOperations(sandbox), ...(commandPrefix && { commandPrefix }) }),
    { ...(createLsToolDefinition(cwd, { operations: lsOps }) as ToolDefinition<any, any>), defaultActive: false },
    remoteSearch(createGrepToolDefinition(cwd), 'grep'),
    remoteSearch(createFindToolDefinition(cwd), 'find'),
  ]
}
