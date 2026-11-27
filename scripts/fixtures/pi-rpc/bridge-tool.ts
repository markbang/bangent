import { request } from 'node:http'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'

type BridgeReply = { output: string; exitCode: number; executor: string }

function call(socketPath: string, body: unknown, signal?: AbortSignal): Promise<BridgeReply> {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath, path: '/exec', method: 'POST', headers: { 'content-type': 'application/json' }, signal }, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (chunk: string) => (text += chunk))
      res.on('end', () => (res.statusCode === 200 ? resolve(JSON.parse(text) as BridgeReply) : reject(new Error(`host bridge returned ${res.statusCode}`))))
    })
    req.on('error', reject)
    req.end(JSON.stringify(body))
  })
}

export default function (pi: ExtensionAPI) {
  const socketPath = process.env.PI_RPC_BRIDGE_SOCKET
  if (!socketPath) throw new Error('PI_RPC_BRIDGE_SOCKET is not set; start Pi through scripts/pi-rpc-capture.ts')
  pi.registerTool({
    name: 'bash',
    label: 'bash (host bridge)',
    description: 'Run a shell command through the host executor',
    parameters: {
      type: 'object',
      properties: { command: { type: 'string', description: 'Command to run' } },
      required: ['command'],
    } as never,
    async execute(toolCallId, params, signal) {
      const { command } = params as { command: string }
      const reply = await call(socketPath, { toolCallId, command, piPid: process.pid }, signal)
      if (reply.exitCode !== 0) throw new Error(`exit ${reply.exitCode}: ${reply.output}`)
      return {
        content: [{ type: 'text', text: reply.output }],
        details: { exitCode: reply.exitCode, executor: reply.executor },
      }
    },
  })
}
