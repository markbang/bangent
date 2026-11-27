import type { ApprovalAnswer, SandboxProvider, SandboxRunInput } from '../chat/types'
import type { PiHost } from './host'

export function lastUserText({ messages }: SandboxRunInput): string {
  const user = [...messages].reverse().find((message) => message.role === 'user')
  return (user?.parts ?? []).flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n')
}

/** One chat's Pi host as the chat app's provider: a run is one prompt, and the run's approvals are answered on the host. */
export function createPiSandboxProvider(host: PiHost): SandboxProvider {
  let current: string | undefined
  return {
    async *run(input) {
      current = input.runId
      try {
        yield* host.rpc.prompt(lastUserText(input))
      } finally {
        if (current === input.runId) current = undefined
      }
    },
    respond({ runId, requestId, confirmed }: ApprovalAnswer) {
      return runId === current && host.respond(requestId, confirmed)
    },
  }
}
