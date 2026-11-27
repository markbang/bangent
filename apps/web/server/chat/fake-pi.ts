import type { UIMessage } from 'ai'
import type { PiAssistantMessage, PiEvent, SandboxProvider, SandboxRunInput } from './types'

export type FakePiProvider = SandboxProvider & {
  /** Resolves once every run started so far has emitted its last event. */
  waitForIdle(): Promise<void>
}

export function stubModelAnswer(messages: UIMessage[]): string {
  const lastUser = [...messages].reverse().find((message) => message.role === 'user')
  const text = lastUser?.parts
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join(' ')
    .trim()
  return text ? `You said: ${text}` : 'Nothing to answer.'
}

/** Fake sandbox running a stub model: deterministic Pi events with a short delay between each. */
export function createFakePiProvider({ delayMs = 5 }: { delayMs?: number } = {}): FakePiProvider {
  const active = new Set<Promise<void>>()

  async function* events({ messages }: SandboxRunInput): AsyncGenerator<PiEvent> {
    const answer = stubModelAnswer(messages)
    const words = answer.match(/\S+\s*/g) ?? [answer]
    const pending: PiAssistantMessage = { role: 'assistant', content: [], stopReason: 'pending', timestamp: 0 }
    const final: PiAssistantMessage = { ...pending, content: [{ type: 'text', text: answer }], stopReason: 'stop' }

    yield { type: 'agent_start' }
    yield { type: 'turn_start' }
    yield { type: 'message_start', message: pending }
    yield { type: 'message_update', assistantMessageEvent: { type: 'text_start', contentIndex: 0 } }
    for (const word of words) {
      await Bun.sleep(delayMs)
      yield { type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: word } }
    }
    yield { type: 'message_update', assistantMessageEvent: { type: 'text_end', contentIndex: 0, content: answer } }
    yield { type: 'message_end', message: final }
    yield { type: 'turn_end', message: final, toolResults: [] }
    yield { type: 'agent_end', messages: [final], willRetry: false }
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
