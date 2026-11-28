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

export const fakeTraceSummary = 'Ran 4 tools.'

type FakeToolStep = {
  name: string
  arguments: Record<string, unknown>
  progress: string
  result: { content: PiTextContent[]; diff?: string }
  isError: boolean
}

function editStep(): FakeToolStep {
  return {
    name: 'edit',
    arguments: { command: 'apply_patch', path: fakeEditPath, additions: 18, deletions: 4 },
    progress: 'Applying patch',
    result: { content: [{ type: 'text', text: `Applied patch to ${fakeEditPath}` }], diff: fakeDiff() },
    isError: false,
  }
}

function traceSteps(): FakeToolStep[] {
  const text = (value: string): PiTextContent[] => [{ type: 'text', text: value }]
  return [
    { name: 'bash', arguments: { command: 'bun test' }, progress: 'Running tests', result: { content: text('34 pass') }, isError: false },
    {
      name: 'read',
      arguments: { path: 'apps/web/src/chat/diff-view.tsx' },
      progress: 'Reading',
      result: { content: text("import { Dialog } from '@bangent/ui'") },
      isError: false,
    },
    editStep(),
    {
      name: 'bash',
      arguments: { command: 'bun run lint' },
      progress: 'Linting',
      result: { content: text('lint: 1 problem in apps/web/src/routes/index.tsx') },
      isError: true,
    },
  ]
}

const traceMinDelayMs = 120

type Scenario = 'text' | 'slow' | 'tool' | 'trace' | 'fail'

function scenarioOf(text: string): Scenario {
  if (/trace/i.test(text)) return 'trace'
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

  async function* toolCallMessage(id: string, step: FakeToolStep, waitMs: number): AsyncGenerator<PiEvent> {
    const toolCall: PiToolCall = { type: 'toolCall', id, name: step.name, arguments: step.arguments }
    const call: PiAssistantMessage = { ...pending, content: [toolCall], stopReason: 'toolUse' }
    yield { type: 'message_start', message: pending }
    yield { type: 'message_update', assistantMessageEvent: { type: 'toolcall_start', contentIndex: 0, id, toolName: step.name } }
    await Bun.sleep(waitMs)
    yield { type: 'message_update', assistantMessageEvent: { type: 'toolcall_delta', contentIndex: 0, delta: JSON.stringify(step.arguments) } }
    yield { type: 'message_update', assistantMessageEvent: { type: 'toolcall_end', contentIndex: 0, toolCall } }
    yield { type: 'message_end', message: call }
    yield { type: 'tool_execution_start', toolCallId: id, toolName: step.name, args: step.arguments }
    await Bun.sleep(waitMs)
    yield {
      type: 'tool_execution_update',
      toolCallId: id,
      toolName: step.name,
      args: step.arguments,
      partialResult: { content: [{ type: 'text', text: step.progress }] },
    }
    await Bun.sleep(waitMs)
    yield { type: 'tool_execution_end', toolCallId: id, toolName: step.name, result: step.result, isError: step.isError }
    yield {
      type: 'turn_end',
      message: call,
      toolResults: [
        { role: 'toolResult', toolCallId: id, toolName: step.name, content: step.result.content, isError: step.isError, timestamp: 0 },
      ],
    }
    yield { type: 'turn_start' }
  }

  async function* toolTurn(runId: string): AsyncGenerator<PiEvent, PiAssistantMessage[]> {
    const step = editStep()
    const id = `${runId}-edit`
    yield* toolCallMessage(id, step, delayMs)
    const call: PiAssistantMessage = {
      ...pending,
      content: [{ type: 'toolCall', id, name: step.name, arguments: step.arguments }],
      stopReason: 'toolUse',
    }
    const final = yield* textMessage(fakeEditSummary, delayMs)
    return [call, final]
  }

  async function* traceTurn(runId: string): AsyncGenerator<PiEvent, PiAssistantMessage[]> {
    const waitMs = Math.max(delayMs, traceMinDelayMs)
    const produced: PiAssistantMessage[] = []
    for (const [index, step] of traceSteps().entries()) {
      const id = `${runId}-trace-${index + 1}`
      yield* toolCallMessage(id, step, waitMs)
      produced.push({
        ...pending,
        content: [{ type: 'toolCall', id, name: step.name, arguments: step.arguments }],
        stopReason: 'toolUse',
      })
    }
    produced.push(yield* textMessage(fakeTraceSummary, delayMs))
    return produced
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
      case 'trace':
        produced = yield* traceTurn(runId)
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
