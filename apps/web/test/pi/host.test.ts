import { afterAll, afterEach, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import type { PiAssistantMessage, PiEvent } from '../../server/chat/types'
import { type PiHost, PiSessionStore, piVersion, startPiHost, startPiSession } from '../../server/pi'
import { SessionStore } from '../../server/sessions/session-store'
import { cleanup, open, tempBase } from '../runtime/helpers'
import { write } from '../workspace/helpers'
import { collect, evidence, groupAlive, mapPrompt, startFakeProvider, textDeltas, textOf, waitUntil, within } from './helpers'

const fake = startFakeProvider()
evidence('provider', { pi: piVersion, url: fake.url, port: fake.port })

const hosts: PiHost[] = []
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.cancel()
  await cleanup()
})
afterAll(() => fake.stop())

const pidOf = (runtime: Awaited<ReturnType<typeof open>>, host: PiHost) => runtime.executor.get(host.run.info().executorRunId!)!.pid

async function hostIn(project: string, data: string) {
  const runtime = await open(data)
  const host = await startPiHost({ runtime, workspace: 'ws', projectRoot: project, holder: 'chat', agentDir: join(data, 'agent'), stateDir: join(data, 'pi'), provider: fake.provider })
  hosts.push(host)
  return { runtime, host }
}

const settledOf = (events: PiEvent[]) => events.at(-1) as Extract<PiEvent, { type: 'agent_settled' }>
const lastAssistant = (events: PiEvent[]) =>
  (events.filter((e) => e.type === 'message_end' && e.message.role === 'assistant').at(-1) as Extract<PiEvent, { type: 'message_end' }>).message as PiAssistantMessage

describe('Pi as an agent-host run', () => {
  test('streams one real prompt over the protocol channel until agent_settled, under the Executor', async () => {
    const { project, data } = tempBase()
    const { runtime, host } = await hostIn(project, data)
    const pid = pidOf(runtime, host)
    expect(groupAlive(pid)).toBe(true)
    expect(host.run.info()).toMatchObject({ mode: 'agent-host', status: 'running', preCheckpoint: 1 })
    expect(runtime.lease('ws')).toMatchObject({ runId: host.run.id, holder: 'chat' })

    const prompt = 'Say hello.'
    const events = await within('agent_settled', 20_000, collect(host.rpc.prompt(prompt)))
    const mapped = await mapPrompt(events, host.run.id)
    const exit = await host.close()
    await waitUntil('the process group to exit', () => !groupAlive(pid))
    const info = runtime.get(host.run.id)!

    evidence('1-process', {
      prompt,
      textDeltas: textDeltas(events),
      settled: settledOf(events),
      ui: { text: textOf(mapped.message), finishReason: mapped.finishReason },
      run: { mode: info.mode, status: info.status, exit, pgid: pid, protocol: info.protocol },
    })
    expect(textDeltas(events)).toEqual(['ack: ', prompt])
    expect(settledOf(events)).toEqual({ type: 'agent_settled', aborted: false })
    expect(events.filter((e) => e.type === 'agent_settled')).toHaveLength(1)
    expect(textOf(mapped.message)).toBe(`ack: ${prompt}`)
    expect(mapped.finishReason).toBe('stop')
    expect(exit).toEqual({ kind: 'exited', code: 0 })
    expect(info).toMatchObject({ status: 'ended', exit, postTrusted: true, protocol: { truncated: false, error: null } })
    expect(info.protocol!.messages).toBeGreaterThan(events.length)
    expect(runtime.lease('ws')).toBeUndefined()
  }, 30_000)

  test('abort mid-stream settles with aborted, then the cancelled run leaves no process behind', async () => {
    const { project, data } = tempBase()
    const { runtime, host } = await hostIn(project, data)
    const pid = pidOf(runtime, host)

    let aborted: Promise<void> | undefined
    const events = await within(
      'agent_settled after abort',
      20_000,
      collect(host.rpc.prompt('Stream slowly. [[slow]]'), (_event, seen) => {
        if (!aborted && textDeltas(seen).length === 3) aborted = host.rpc.abort()
      }),
    )
    await within('the abort response', 5_000, aborted!)
    const mapped = await mapPrompt(events, host.run.id)
    const assistant = lastAssistant(events)
    const exit = await host.cancel()
    await waitUntil('the process group to exit', () => !groupAlive(pid))
    const info = runtime.get(host.run.id)!

    evidence('4-abort', {
      textDeltas: textDeltas(events),
      stopReason: assistant.stopReason,
      settled: settledOf(events),
      finishReason: mapped.finishReason,
      exit,
      runStatus: info.status,
      pgid: pid,
      groupAlive: groupAlive(pid),
    })
    expect(textDeltas(events).length).toBeGreaterThanOrEqual(3)
    expect(textDeltas(events).length).toBeLessThan(60)
    expect(assistant.stopReason).toBe('aborted')
    expect(settledOf(events)).toEqual({ type: 'agent_settled', aborted: true })
    expect(mapped.finishReason).toBe('interrupted')
    expect(textOf(mapped.message)).toBe(textDeltas(events).join(''))
    expect(exit.kind).toBe('cancelled')
    expect(info).toMatchObject({ status: 'ended', exit })
    expect(groupAlive(pid)).toBe(false)
  }, 30_000)
})

describe('Pi session persistence', () => {
  test("the chat session's Pi session id survives new stores and a new runtime, and the reopened Pi recovers the completed reply", async () => {
    const { base, project, data } = tempBase()
    write(project, { 'a.txt': 'original' })
    const dbPath = join(base, 'bangent.sqlite')
    const sessions = new SessionStore({ path: dbPath })
    const chat = sessions.forOwner('user-test').create().id
    sessions.close()

    const firstStore = new PiSessionStore({ path: dbPath })
    const firstRuntime = await open(data)
    const first = await startPiSession(firstStore, chat, { runtime: firstRuntime, workspace: 'ws', projectRoot: project, holder: chat, agentDir: join(data, 'agent'), stateDir: join(data, 'pi'), provider: fake.provider })
    hosts.push(first.host)
    const prompt = 'Remember the word heron.'
    const events = await within('agent_settled', 20_000, collect(first.host.rpc.prompt(prompt)))
    const completed = textOf((await mapPrompt(events)).message)
    await first.host.close()
    await firstRuntime.close()
    firstStore.close()

    const secondStore = new PiSessionStore({ path: dbPath })
    const storedId = secondStore.get(chat)
    const secondRuntime = await open(data)
    const second = await startPiSession(secondStore, chat, { runtime: secondRuntime, workspace: 'ws', projectRoot: project, holder: chat, agentDir: join(data, 'agent'), stateDir: join(data, 'pi'), provider: fake.provider })
    hosts.push(second.host)
    const messages = await second.host.rpc.messages()
    const recovered = messages
      .filter((m): m is PiAssistantMessage => m.role === 'assistant')
      .map((m) => m.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join(''))
    await second.host.close()
    secondStore.close()

    evidence('3-session', {
      chatSession: chat,
      storedPiSessionId: storedId,
      first: { sessionId: first.state.sessionId, resumed: first.resumed },
      second: { sessionId: second.state.sessionId, resumed: second.resumed, messageCount: second.state.messageCount },
      recoveredRoles: messages.map((m) => m.role),
      recoveredAssistantText: recovered,
    })
    expect(first.resumed).toBe(false)
    expect(storedId).toBe(first.state.sessionId)
    expect(second.resumed).toBe(true)
    expect(second.state.sessionId).toBe(first.state.sessionId)
    expect(second.state.sessionFile).toBe(first.state.sessionFile!)
    expect(completed).toBe(`ack: ${prompt}`)
    expect(recovered).toEqual([completed])
  }, 40_000)
})
