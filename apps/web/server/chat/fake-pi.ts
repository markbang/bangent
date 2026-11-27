import type { UIMessage } from 'ai'
import type { PiAssistantMessage, PiEvent, PiTextContent, PiToolCall, SandboxProvider, SandboxRunInput } from './types'

export type FakePiProvider = SandboxProvider & {
  /** Resolves once every run started so far has emitted its last event. */
  waitForIdle(): Promise<void>
}

function lastUserText(messages: UIMessage[]): string {
  const lastUser = [...messages].reverse().find((message) => message.role === 'user')
  return (
    lastUser?.parts
      .flatMap((part) => (part.type === 'text' ? [part.text] : []))
      .join(' ')
      .trim() ?? ''
  )
}

export function stubModelAnswer(messages: UIMessage[]): string {
  const text = lastUserText(messages)
  return text ? `You said: ${text}` : 'Nothing to answer.'
}

export const fakeEditPath = 'apps/web/src/routes/index.tsx'
export const fakeEditSummary = 'Updated the editor route.'
export const fakeErrorMessage = 'The stub model failed on purpose.'

/** A 40-line unified diff with 18 additions and 4 deletions. */
export function fakeDiff(): string {
  const body: string[] = []
  for (let line = 1; line <= 14; line++) body.push(` const context${line} = ${line}`)
  for (let line = 1; line <= 4; line++) body.push(`-const removed${line} = ${line}`)
  for (let line = 1; line <= 18; line++) body.push(`+const added${line} = ${line}`)
  return [
    `diff --git a/${fakeEditPath} b/${fakeEditPath}`,
    `--- a/${fakeEditPath}`,
    `+++ b/${fakeEditPath}`,
    '@@ -1,18 +1,32 @@',
    ...body,
  ].join('\n')
}

type Scenario = 'text' | 'slow' | 'tool' | 'fail'

function scenarioOf(text: string): Scenario {
  if (/fail/i.test(text)) return 'fail'
  if (/interrupt|slow/i.test(text)) return 'slow'
  if (/diff|tool|edit/i.test(text)) return 'tool'
  return 'text'
}

const slowFactor = 5

const pending: PiAssistantMessage = { role: 'assistant', content: [], stopReason: 'pending', timestamp: 0 }

/** Fake sandbox running a stub model: deterministic Pi events with a short delay between each. */
export function createFakePiProvider({ delayMs = 5 }: { delayMs?: number } = {}): FakePiProvider {
  const active = new Set<Promise<void>>()
  const failedChats = new Set<string>()

  async function* textMessage(answer: string, wordDelayMs: number): AsyncGenerator<PiEvent, PiAssistantMessage> {
    const words = answer.match(/\S+\s*/g) ?? [answer]
    const final: PiAssistantMessage = { ...pending, content: [{ type: 'text', text: answer }], stopReason: 'stop' }
    yield { type: 'message_start', message: pending }
    yield { type: 'message_update', assistantMessageEvent: { type: 'text_start', contentIndex: 0 } }
    for (const word of words) {
      await Bun.sleep(wordDelayMs)
      yield { type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: word } }
    }
    yield { type: 'message_update', assistantMessageEvent: { type: 'text_end', contentIndex: 0, content: answer } }
    yield { type: 'message_end', message: final }
    yield { type: 'turn_end', message: final, toolResults: [] }
    return final
  }

  async function* toolTurn(runId: string): AsyncGenerator<PiEvent, PiAssistantMessage[]> {
    const toolCall: PiToolCall = {
      type: 'toolCall',
      id: `${runId}-edit`,
      name: 'edit',
      arguments: { command: 'apply_patch', path: fakeEditPath, additions: 18, deletions: 4 },
    }
    const call: PiAssistantMessage = { ...pending, content: [toolCall], stopReason: 'toolUse' }
    const diff = fakeDiff()
    const content: PiTextContent[] = [{ type: 'text', text: `Applied patch to ${fakeEditPath}` }]
    const result = { content, diff }

    yield { type: 'message_start', message: pending }
    yield { type: 'message_update', assistantMessageEvent: { type: 'toolcall_start', contentIndex: 0, id: toolCall.id, toolName: toolCall.name } }
    await Bun.sleep(delayMs)
    yield { type: 'message_update', assistantMessageEvent: { type: 'toolcall_delta', contentIndex: 0, delta: JSON.stringify(toolCall.arguments) } }
    yield { type: 'message_update', assistantMessageEvent: { type: 'toolcall_end', contentIndex: 0, toolCall } }
    yield { type: 'message_end', message: call }
    yield { type: 'tool_execution_start', toolCallId: toolCall.id, toolName: toolCall.name, args: toolCall.arguments }
    await Bun.sleep(delayMs)
    yield {
      type: 'tool_execution_update',
      toolCallId: toolCall.id,
      toolName: toolCall.name,
      args: toolCall.arguments,
      partialResult: { content: [{ type: 'text', text: 'Applying patch' }] },
    }
    await Bun.sleep(delayMs)
    yield { type: 'tool_execution_end', toolCallId: toolCall.id, toolName: toolCall.name, result, isError: false }
    yield {
      type: 'turn_end',
      message: call,
      toolResults: [
        { role: 'toolResult', toolCallId: toolCall.id, toolName: toolCall.name, content, isError: false, timestamp: 0 },
      ],
    }
    yield { type: 'turn_start' }
    const final = yield* textMessage(fakeEditSummary, delayMs)
    return [call, final]
  }

  async function* failedTurn(): AsyncGenerator<PiEvent, PiAssistantMessage> {
    const failed: PiAssistantMessage = { ...pending, stopReason: 'error', errorMessage: fakeErrorMessage }
    yield { type: 'message_start', message: pending }
    await Bun.sleep(delayMs)
    yield { type: 'message_end', message: failed }
    yield { type: 'turn_end', message: failed, toolResults: [] }
    return failed
  }

  async function* events({ runId, chatId, messages }: SandboxRunInput): AsyncGenerator<PiEvent> {
    let scenario = scenarioOf(lastUserText(messages))
    if (scenario === 'fail') {
      if (chatId !== undefined && failedChats.has(chatId)) scenario = 'text'
      else if (chatId !== undefined) failedChats.add(chatId)
    }

    yield { type: 'agent_start' }
    yield { type: 'turn_start' }
    let produced: PiAssistantMessage[]
    switch (scenario) {
      case 'fail':
        produced = [yield* failedTurn()]
        break
      case 'tool':
        produced = yield* toolTurn(runId)
        break
      default:
        produced = [yield* textMessage(stubModelAnswer(messages), scenario === 'slow' ? delayMs * slowFactor : delayMs)]
    }
    yield { type: 'agent_end', messages: produced, willRetry: false }
    yield { type: 'agent_settled', aborted: false }
  }

  return {
    async *run(input) {
      let done!: () => void
      const tracked = new Promise<void>((resolve) => (done = resolve))
      active.add(tracked)
      try {
        yield* events(input)
      } finally {
        active.delete(tracked)
        done()
      }
    },
    async waitForIdle() {
      while (active.size > 0) await Promise.all(active)
    },
  }
}
