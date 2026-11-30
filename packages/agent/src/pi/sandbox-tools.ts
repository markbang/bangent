import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, resolve, sep } from 'node:path'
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
export type CommandEnvironment = () => Record<'BANGENT_BASE_URL' | 'BANGENT_API_KEY' | 'BANGENT_SESSION_ID' | 'BANGENT_PROJECT_ID', string>
export type Sandbox = { client: SandboxClient; privateDir: string; commandEnv?: CommandEnvironment }

const within = (dir: string, path: string) => path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep)

/** Pi's bash tool saves a truncated command's full output in the server's temp directory and names it in the result. */
const piOutputFile = (path: string) => dirname(path) === resolve(tmpdir()) && basename(path).startsWith('pi-')

/** The fs side of a tool: the server's own filesystem for private paths, the sandbox's for every other. */
function router({ client, privateDir }: Sandbox) {
  const root = resolve(privateDir)
  const local = (path: string) => within(root, resolve(path)) || piOutputFile(resolve(path))
  return {
    local,
    read: (path: string) => (local(path) ? readLocal(path) : client.readFile(path)),
    fs: ((request: Parameters<SandboxClient['fs']>[0]) => (local(request.path) ? localFs(request) : client.fs(request))) as SandboxClient['fs'],
  }
}

/** The sandbox job of a tool call: the same name before and after a restart, so the server comes back to it (ADR 0020). */
export const bashJobId = (sessionId: string, toolCallId: string) => `${sessionId}/${toolCallId}`

/**
 * Commands of the bash tool and of `!`: sandbox job `jobId`, with Pi's `PI_*` metadata and this Chat's platform environment.
 * The server's own environment, keys included, never crosses. With `attach` it only reads a job that already runs.
 */
export function sandboxBashOperations(sandbox: Sandbox, jobId: string = crypto.randomUUID(), { attach = false }: { attach?: boolean } = {}): BashOperations {
  const { local } = router(sandbox)
  return {
    exec: async (command, cwd, { onData, signal, timeout, env }) => {
      if (local(cwd)) {
        throw new Error(`Commands run in the sandbox, which cannot see ${cwd}. Use read, edit and write for the files here.`)
      }
      const sessionEnv = Object.fromEntries(Object.entries(env ?? {}).filter((entry): entry is [string, string] => entry[0].startsWith('PI_') && entry[1] !== undefined))
      const request = { id: jobId, command, cwd, ...(timeout !== undefined && { timeout }), env: { ...sessionEnv, ...sandbox.commandEnv?.() }, ...(attach && { attach }) }
      return sandbox.client.exec(request, { onData, ...(signal && { signal }) })
    },
  }
}

/** Pi's bash tool on sandbox job `jobId`. */
export const sandboxBashTool = (sandbox: Sandbox, cwd: string, jobId: string, options: { commandPrefix?: string; attach?: boolean } = {}): ToolDefinition<any, any> =>
  createBashToolDefinition(cwd, { operations: sandboxBashOperations(sandbox, jobId, { attach: options.attach ?? false }), ...(options.commandPrefix && { commandPrefix: options.commandPrefix }) }) as ToolDefinition<any, any>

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
    {
      ...sandboxBashTool(sandbox, cwd, ''),
      execute: (id, params, signal, onUpdate, ctx) =>
        sandboxBashTool(sandbox, cwd, bashJobId(ctx?.sessionManager.getSessionId() ?? crypto.randomUUID(), id), { ...(commandPrefix && { commandPrefix }) }).execute(id, params, signal, onUpdate, ctx),
    },
    { ...(createLsToolDefinition(cwd, { operations: lsOps }) as ToolDefinition<any, any>), defaultActive: false },
    remoteSearch(createGrepToolDefinition(cwd), 'grep'),
    remoteSearch(createFindToolDefinition(cwd), 'find'),
  ]
}
