import { tmpdir } from 'node:os'
import { basename, dirname, resolve } from 'node:path'
import { localFs, readLocal } from '@bangent/sandbox';
import type { FsRequest, SandboxClient } from '@bangent/sandbox';
import { createBashToolDefinition, createEditToolDefinition, createFindToolDefinition, createGrepToolDefinition, createLsToolDefinition, createReadToolDefinition, createWriteToolDefinition, defineTool } from '@earendil-works/pi-coding-agent';
import type { BashOperations, EditOperations, LsOperations, ReadOperations, ToolDefinition, WriteOperations } from '@earendil-works/pi-coding-agent';

/**
 * Where Pi's tools act when the server runs beside a sandbox (ADR 0019). Every path is the sandbox's; the one exception is the
 * file Pi's bash tool writes in the server when it truncates a command's output, which the next `read` must reach.
 */
export type CommandEnvironment = () => Record<'BANGENT_BASE_URL' | 'BANGENT_API_KEY' | 'BANGENT_SESSION_ID' | 'BANGENT_PROJECT_ID', string>
export type Sandbox = { client: SandboxClient; commandEnv?: CommandEnvironment }

/** Pi's bash tool saves a truncated command's full output in the agent's temp directory and names it in the result. */
const piOutputFile = (path: string) => dirname(path) === resolve(tmpdir()) && basename(path).startsWith('pi-')

const isReadOnlyFs = (request: FsRequest): boolean =>
  request.op === 'stat' ||
  request.op === 'exists' ||
  request.op === 'mime' ||
  (request.op === 'access' && request.write !== true)

/**
 * The fs side of a tool: every write, edit, mkdir and write-access check always goes to the sandbox. Only read-only access
 * to Pi's truncated output files stays local to the agent process.
 */
function router({ client }: Sandbox) {
  return {
    read: (path: string) => (piOutputFile(resolve(path)) ? readLocal(path) : client.readFile(path)),
    fs: <Op extends FsRequest['op']>(request: Extract<FsRequest, { op: Op }>) =>
      isReadOnlyFs(request) && piOutputFile(resolve(request.path)) ? localFs<Op>(request) : client.fs<Op>(request),
  }
}

/** The sandbox job of a tool call: the same name before and after a restart, so the server comes back to it (ADR 0020). */
export const bashJobId = (sessionId: string, toolCallId: string) => `${sessionId}/${toolCallId}`

/**
 * Commands of the bash tool and of `!`: sandbox job `jobId`, with Pi's `PI_*` metadata and this Chat's platform environment.
 * The server's own environment, keys included, never crosses. With `attach` it only reads a job that already runs.
 */
export function sandboxBashOperations(sandbox: Sandbox, jobId: string = crypto.randomUUID(), { attach = false }: { attach?: boolean } = {}): BashOperations {
  return {
    exec: async (command, cwd, { onData, signal, timeout, env }) => {
      const sessionEnv = Object.fromEntries(Object.entries(env ?? {}).filter((entry): entry is [string, string] => entry[0].startsWith('PI_') && entry[1] !== undefined))
      const request = { id: jobId, command, cwd, ...(timeout !== undefined && { timeout }), env: { ...sessionEnv, ...sandbox.commandEnv?.() }, ...(attach && { attach }) }
      return sandbox.client.exec(request, { onData, ...(signal && { signal }) })
    },
  }
}

/** Pi's bash tool on sandbox job `jobId`. */
export const sandboxBashTool = (sandbox: Sandbox, cwd: string, jobId: string, options: { commandPrefix?: string; attach?: boolean } = {}) =>
  defineTool(createBashToolDefinition(cwd, { operations: sandboxBashOperations(sandbox, jobId, { attach: options.attach ?? false }), ...(options.commandPrefix && { commandPrefix: options.commandPrefix }) }))

export interface SandboxToolsOptions {
  cwd: string
  /** `shellCommandPrefix` from Pi's settings, applied before the command leaves the server, as the CLI applies it. */
  commandPrefix?: string
  /** `images.autoResize` from Pi's settings. */
  autoResizeImages?: boolean
}

/** Pi's built-in tools with their work moved to the sandbox; names, schemas, prompts and results are Pi's own. */
export function sandboxTools(sandbox: Sandbox, { cwd, commandPrefix, autoResizeImages }: SandboxToolsOptions): Array<ToolDefinition> {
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
      await sandbox.client.fs({ op: 'write', path, content })
    },
    mkdir: async (path) => {
      await sandbox.client.fs({ op: 'mkdir', path })
    },
  }
  const editOps: EditOperations = {
    readFile: (path) => sandbox.client.readFile(path),
    writeFile: writeOps.writeFile,
    access: async (path) => {
      await sandbox.client.fs({ op: 'access', path, write: true })
    },
  }
  const lsOps: LsOperations = {
    exists: (path) => sandbox.client.fs({ op: 'exists', path }),
    stat: async (path) => {
      const { directory } = await sandbox.client.fs({ op: 'stat', path })
      return { isDirectory: () => directory }
    },
    readdir: (path) => sandbox.client.fs({ op: 'readdir', path }),
  }

  /** Pi's grep and find spawn ripgrep and fd: they run whole in the sandbox (`/tool`). */
  const remoteSearch = (definition: ToolDefinition, name: 'grep' | 'find'): ToolDefinition => ({
    ...definition,
    defaultActive: false,
    async execute(id, params, signal, onUpdate, ctx) {
      const result = await sandbox.client.tool(name, cwd, params, signal)
      return { ...result, details: result.details }
    },
  })

  return [
    defineTool(createReadToolDefinition(cwd, { operations: readOps, ...(autoResizeImages !== undefined && { autoResizeImages }) })),
    defineTool(createWriteToolDefinition(cwd, { operations: writeOps })),
    defineTool(createEditToolDefinition(cwd, { operations: editOps })),
    {
      ...sandboxBashTool(sandbox, cwd, ''),
      execute: (id, params, signal, onUpdate, ctx) =>
        sandboxBashTool(sandbox, cwd, bashJobId(ctx?.sessionManager.getSessionId() ?? crypto.randomUUID(), id), { ...(commandPrefix && { commandPrefix }) }).execute(id, params, signal, onUpdate, ctx),
    },
    defineTool({ ...createLsToolDefinition(cwd, { operations: lsOps }), defaultActive: false }),
    remoteSearch(defineTool(createGrepToolDefinition(cwd)), 'grep'),
    remoteSearch(defineTool(createFindToolDefinition(cwd)), 'find'),
  ]
}
