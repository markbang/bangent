import { readUIMessageStream, type FinishReason, type UIMessage, type UIMessageChunk } from 'ai'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { FakeProvider } from '../../../../scripts/fixtures/pi-rpc/fake-openai'
import { initialPiMapState, mapPiEvent } from '../../server/chat/map-pi-event'
import type { PiEvent } from '../../server/chat/types'
import type { PiProvider } from '../../server/pi'

export type MappedPrompt = { chunks: UIMessageChunk[]; message: UIMessage | undefined; finishReason: FinishReason | undefined; errors: string[] }

/** Runs one prompt's events through `mapPiEvent` and rebuilds the UIMessage the browser would see. */
export async function mapPrompt(events: PiEvent[], runId = 'run'): Promise<MappedPrompt> {
  let state = initialPiMapState(runId)
  const chunks = events.flatMap((event) => {
    const result = mapPiEvent(state, event)
    state = result.state
    return result.chunks
  })
  const stream = new ReadableStream<UIMessageChunk>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      controller.close()
    },
  })
  const errors: string[] = []
  let message: UIMessage | undefined
  for await (const next of readUIMessageStream({ stream, onError: (error) => errors.push(error instanceof Error ? error.message : String(error)) })) message = next
  const finish = chunks.filter((chunk) => chunk.type === 'finish').at(-1)
  return { chunks, message, finishReason: finish?.type === 'finish' ? finish.finishReason : undefined, errors }
}

export const textOf = (message: UIMessage | undefined) =>
  (message?.parts ?? [])
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('')

const fixtures = join(import.meta.dir, '../../../../scripts/fixtures/pi-rpc')

export type ProviderRequest = { reply: number; model: string; system: string; tools: string[]; messages: { role: string; text: string; tool_call_id?: string; tool_calls?: string[] }[] }

/** The deterministic local provider and the Pi extension that registers it; no key, no external network. `requests` is what Pi sent it. */
export function startFakeProvider(): { url: string; port: number; provider: PiProvider; requests: ProviderRequest[]; stop: () => void } {
  const fake = new FakeProvider()
  const url = fake.start()
  const requests: ProviderRequest[] = []
  fake.attach({ add: (dir, raw) => dir === 'provider' && requests.push(raw as ProviderRequest) })
  return {
    url,
    port: Number(new URL(url).port),
    requests,
    provider: { extensions: [join(fixtures, 'fake-provider.ts')], provider: 'fake', model: 'fake-1', env: { PI_RPC_FAKE_BASE_URL: url } },
    stop: () => fake.stop(),
  }
}

const fakeModel = (id: string) => ({ id, name: id, reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128000, maxTokens: 4096 })

/** The local fake provider as a `models.json` entry, the way a user configures a compatible endpoint: no extension, no flag. */
export const fakeModelsJson = (url: string, models = ['fake-1']) => ({
  providers: { fake: { baseUrl: url, api: 'openai-completions', apiKey: 'local-fake-not-a-secret', models: models.map(fakeModel) } },
})

/** Pi's agent directory with the fake provider and `defaultModel`, as the settings page or the agent would leave it. */
export function writeFakeAgent(agentDir: string, url: string, { models = ['fake-1'], defaultModel = models[0]! }: { models?: string[]; defaultModel?: string } = {}): void {
  mkdirSync(agentDir, { recursive: true })
  writeFileSync(join(agentDir, 'models.json'), JSON.stringify(fakeModelsJson(url, models)))
  writeFileSync(join(agentDir, 'settings.json'), JSON.stringify({ defaultProvider: 'fake', defaultModel }))
}

export function groupAlive(pgid: number): boolean {
  return Bun.spawnSync(['pgrep', '-g', String(pgid)]).exitCode === 0
}

export async function waitUntil(what: string, check: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`)
    await Bun.sleep(20)
  }
}

export async function within<T>(what: string, timeoutMs: number, promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`timed out after ${timeoutMs} ms waiting for ${what}`)), timeoutMs)))
  try {
    return await Promise.race([promise, late])
  } finally {
    clearTimeout(timer)
  }
}

/** Collects a prompt's events through `agent_settled`; `onEvent` may act mid-stream. */
export async function collect(events: AsyncIterable<PiEvent>, onEvent: (event: PiEvent, seen: PiEvent[]) => void = () => {}): Promise<PiEvent[]> {
  const seen: PiEvent[] = []
  for await (const event of events) {
    seen.push(event)
    onEvent(event, seen)
  }
  return seen
}

export const textDeltas = (events: PiEvent[]) =>
  events.flatMap((event) => (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta' ? [event.assistantMessageEvent.delta] : []))

export function evidence(name: string, value: unknown): void {
  console.log(`pi-evidence ${name}: ${JSON.stringify(value)}`)
}
