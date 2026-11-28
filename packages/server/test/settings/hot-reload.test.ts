import { afterAll, afterEach, describe, expect, test } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { UIMessageChunk } from 'ai'
import { agentDirOf, boot, type Booted, readChunks, textOfChunks } from '../local/helpers'
import { evidence, startFakeProvider, within, writeFakeAgent } from '../pi/helpers'
import { cleanup, tempBase } from '../runtime/helpers'

const fake = startFakeProvider()
const booted: Booted[] = []
afterEach(async () => {
  for (const server of booted.splice(0)) await server.close()
  await cleanup()
})
afterAll(() => fake.stop())

async function hostPid(server: Booted, chatId: string): Promise<number> {
  const session = await server.local.pi!.session(chatId)
  return server.local.runtime!.executor.get(session!.host.run.info().executorRunId!)!.pid
}

async function chat(server: Booted, chatId: string, text: string, onChunk?: (chunk: UIMessageChunk) => void) {
  const streamed = await within(`the reply to ${text}`, 30_000, readChunks(await server.chat(chatId, text), (chunk) => void onChunk?.(chunk)))
  return { errors: streamed.chunks.filter((c) => c.type === 'error'), text: textOfChunks(streamed.chunks), last: streamed.chunks.at(-1), model: fake.requests.at(-1)?.model }
}

describe("Pi's files apply without a restart", () => {
  test('files written while the server runs answer the next prompt; a prompt in progress is not cut; a new chat takes the new default and an old one keeps its model', async () => {
    const { base } = tempBase()
    const server = await boot(base, { env: { BANGENT_PROVIDER: 'pi' } })
    booted.push(server)
    const a = server.sessions.create().id
    const unset = await chat(server, a, 'hello')

    writeFakeAgent(agentDirOf(base), fake.url, { models: ['fake-1', 'fake-2'] })
    const first = await chat(server, a, 'Say hello.')
    const pidBefore = await hostPid(server, a)
    const piSession = (await server.local.pi!.session(a))!.state.sessionId

    let changed = false
    const slow = await chat(server, a, 'Count slowly. [[slow]]', (chunk) => {
      if (chunk.type !== 'text-delta' || changed) return
      changed = true
      writeFileSync(join(agentDirOf(base), 'settings.json'), JSON.stringify({ defaultProvider: 'fake', defaultModel: 'fake-2' }))
    })
    const again = await chat(server, a, 'Again.')
    const resumed = (await server.local.pi!.session(a))!
    const pidAfter = await hostPid(server, a)
    const b = server.sessions.create().id
    const fresh = await chat(server, b, 'Hi.')
    const config = await (await server.app.fetch(new Request('http://localhost/api/config'))).json()

    evidence('hot-reload', { unset, first, slow: { last: slow.last, words: slow.text.split(' ').length }, again, fresh, pids: [pidBefore, pidAfter], piSession, resumed: resumed.state.sessionId, config, logs: server.logs })
    expect(unset.errors).toEqual([{ type: 'error', errorText: expect.stringMatching(/^Pi has no model: no model is available/) }])
    expect(first).toMatchObject({ errors: [], text: 'ack: Say hello.', model: 'fake-1' })
    expect(changed).toBe(true)
    expect(slow.last).toEqual({ type: 'finish', finishReason: 'stop' })
    expect(slow.errors).toEqual([])
    expect(again).toMatchObject({ errors: [], text: 'ack: Again.', model: 'fake-1' })
    expect(pidAfter).not.toBe(pidBefore)
    expect(resumed.resumed).toBe(true)
    expect(resumed.state.sessionId).toBe(piSession)
    expect(fresh).toMatchObject({ errors: [], text: 'ack: Hi.', model: 'fake-2' })
    expect(config).toMatchObject({ status: 'ready', model: 'fake/fake-2' })
    expect(server.logs.map((line) => line.split(' (requested')[0])).toEqual(['bangent provider: pi has no model: ' + `no model is available: add a provider and its key in Settings or in ${join(agentDirOf(base), 'models.json')}; chat requests answer with this error`, 'bangent provider: pi (fake/fake-1)', 'bangent provider: pi (fake/fake-2)'])
  }, 90_000)
})
