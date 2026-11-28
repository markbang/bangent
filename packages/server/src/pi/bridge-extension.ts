import { request } from 'node:http'
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent'
import { approvalMessage, approvalQuestion } from './approval-prompt'

/**
 * Loaded by Pi (Node, with `--no-builtin-tools`): registers `bash`, `read`, `write` and `edit`, each one request to the
 * agent-host run's tool bridge. Nothing runs in Pi's process. A bash request the bridge holds for approval is put to the
 * user through `ctx.ui.confirm`, and the answer goes back to the bridge, which runs the command only if the host recorded
 * the same answer. Every bridge error reaches the model as the tool's error, with the bridge's code and message.
 */

const socketEnv = 'BANGENT_TOOL_SOCKET'
const tokenEnv = 'BANGENT_TOOL_TOKEN'

type Reply = { ok: true; result: any } | { ok: false; error: { code: string; message: string; approvalId?: string; argv?: string[]; cwd?: string } }

class BridgeToolError extends Error {
  constructor(readonly code: string, message: string) {
    super(`${code}: ${message}`)
  }
}

export default function (pi: ExtensionAPI) {
  const socketPath = process.env[socketEnv]
  const token = process.env[tokenEnv]
  if (!socketPath || !token) throw new Error(`${socketEnv} and ${tokenEnv} are not set; Pi must run as a Runtime agent-host run`)

  const call = (path: string, body: unknown, signal?: AbortSignal): Promise<Reply> =>
    new Promise((resolve, reject) => {
      const req = request({ socketPath, path, method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, signal }, (res) => {
        let text = ''
        res.setEncoding('utf8')
        res.on('data', (chunk: string) => (text += chunk))
        res.on('end', () => {
          try {
            resolve(JSON.parse(text) as Reply)
          } catch {
            reject(new BridgeToolError('bridge_failed', `the tool bridge answered HTTP ${res.statusCode} with a body that is not JSON`))
          }
        })
      })
      req.on('error', (error) => reject(new BridgeToolError('bridge_failed', `could not reach the tool bridge: ${error.message}`)))
      req.end(JSON.stringify(body))
    })

  const unwrap = (reply: Reply) => {
    if (reply.ok) return reply.result
    throw new BridgeToolError(reply.error.code, reply.error.message)
  }

  const tool = (name: string, args: Record<string, unknown>, signal?: AbortSignal) => call('/tools', { tool: name, args }, signal).then(unwrap)

  const text = (value: string) => [{ type: 'text' as const, text: value }]

  const stringParam = (description: string) => ({ type: 'string', description })

  pi.registerTool({
    name: 'read',
    label: 'read',
    description: 'Read a UTF-8 file in the workspace, or a skill file at the path the skills list gives. path is relative to the workspace root, or absolute.',
    parameters: { type: 'object', properties: { path: stringParam('File path relative to the workspace root, or absolute') }, required: ['path'], additionalProperties: false } as never,
    async execute(_id, params, signal) {
      const result = await tool('read', { path: (params as { path: unknown }).path }, signal)
      return { content: text(result.content), details: { path: result.path, bytes: result.bytes } }
    },
  })

  pi.registerTool({
    name: 'write',
    label: 'write',
    description: 'Create or replace a file in the workspace with content. path is relative to the workspace root, or absolute inside it.',
    parameters: {
      type: 'object',
      properties: { path: stringParam('File path relative to the workspace root, or absolute inside it'), content: stringParam('The whole new content') },
      required: ['path', 'content'],
      additionalProperties: false,
    } as never,
    async execute(_id, params, signal) {
      const { path, content } = params as { path: unknown; content: unknown }
      const result = await tool('write', { path, content }, signal)
      return { content: text(`Wrote ${result.bytes} bytes to ${result.path}`), details: result }
    },
  })

  pi.registerTool({
    name: 'edit',
    label: 'edit',
    description: 'Replace the one occurrence of oldText with newText in a workspace file.',
    parameters: {
      type: 'object',
      properties: { path: stringParam('File path relative to the workspace root, or absolute inside it'), oldText: stringParam('Exact text to replace; must occur once'), newText: stringParam('Replacement text') },
      required: ['path', 'oldText', 'newText'],
      additionalProperties: false,
    } as never,
    async execute(_id, params, signal) {
      const { path, oldText, newText } = params as { path: unknown; oldText: unknown; newText: unknown }
      const result = await tool('edit', { path, oldText, newText }, signal)
      return { content: text(`Edited ${result.path} (${result.bytes} bytes)`), details: result }
    },
  })

  pi.registerTool({
    name: 'bash',
    label: 'bash',
    description:
      'Run a program in the workspace. argv is the program and each argument as separate strings; there is no shell. Read-only programs (cat, ls, grep, git status, …) run at once; anything else waits for the user to approve it.',
    parameters: {
      type: 'object',
      properties: {
        argv: { type: 'array', items: { type: 'string' }, minItems: 1, description: 'Program and arguments' },
        cwd: stringParam('Working directory relative to the workspace root; default the root'),
        timeoutMs: { type: 'integer', minimum: 1, description: 'Wall-clock limit in milliseconds' },
      },
      required: ['argv'],
      additionalProperties: false,
    } as never,
    async execute(_id, params, signal, _onUpdate, ctx: ExtensionContext) {
      const { argv, cwd, timeoutMs } = params as { argv: unknown; cwd?: unknown; timeoutMs?: unknown }
      const args = { argv, ...(cwd !== undefined && { cwd }), ...(timeoutMs !== undefined && { timeoutMs }) }
      let reply = await call('/tools', { tool: 'bash', args }, signal)
      if (!reply.ok && reply.error.code === 'approval_pending') {
        const { approvalId, argv: pendingArgv = [], cwd: pendingCwd = '' } = reply.error
        const confirmed = await ctx.ui.confirm(approvalQuestion, approvalMessage(approvalId!, pendingArgv, pendingCwd), { signal })
        reply = await call(`/approvals/${encodeURIComponent(approvalId!)}`, { confirmed }, signal)
      }
      return bashResult(unwrap(reply))
    },
  })
}

type BashResult = { runId: string; exit: { kind: string; code?: number; signal?: string }; stdout: string; stderr: string; truncated: { stdout: boolean; stderr: boolean } }

function bashResult(result: BashResult) {
  const { runId, exit } = result
  const status = exit.kind === 'exited' ? `exit ${exit.code}` : `${exit.kind}${exit.signal ? ` ${exit.signal}` : ''}`
  const output = [result.stdout, result.stderr ? `[stderr]\n${result.stderr}` : ''].filter(Boolean).join('\n')
  const truncated = result.truncated.stdout || result.truncated.stderr ? ' (output truncated)' : ''
  const body = `${output}${output.endsWith('\n') || output === '' ? '' : '\n'}[run ${runId}: ${status}${truncated}]`
  if (exit.kind !== 'exited' || exit.code !== 0) throw new BridgeToolError('command_failed', body)
  return { content: [{ type: 'text' as const, text: body }], details: { runId, exit } }
}
