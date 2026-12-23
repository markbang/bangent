import { describe, expect, test } from 'bun:test'
import { ApiError, createSessionView } from '@bangent/sdk'
import type { SessionListEvent, SessionSnapshot, StreamedRecord } from '@bangent/sdk'
import {
  anyChannelRestarting,
  initialRestartChannels,
  isAgentRestarting,
  isChatAgentRestarting,
  retryWhileAgentRestarting,
  setRestartChannel,
  watchSessionListLoop,
} from '../src/chat/agent-restart'
import { createSessionSync } from '../src/chat/use-session'
import type { SessionLoad, SessionSyncClient } from '../src/chat/use-session'
import { translate } from '../src/i18n/translate'

const piUnavailable = () => new ApiError(503, 'pi-unavailable', 'The agent is unavailable. Try again when it is running.')

function makeSnapshot(id = 's1', cursor: string | null = '0:1'): SessionSnapshot {
  return {
    session: {
      id,
      project: '.',
      cwd: '/workspace',
      title: 'Test session',
    },
    cursor,
    view: createSessionView(),
    draft: '',
    history: { before: null },
  }
}

describe('agent restart detection and state', () => {
  test('matches only 503 pi-unavailable ApiError', () => {
    expect(isAgentRestarting(piUnavailable())).toBe(true)
    expect(isAgentRestarting(new ApiError(503, 'unknown', 'Unavailable'))).toBe(false)
    expect(isAgentRestarting(new ApiError(502, 'pi-unavailable', 'Bad gateway'))).toBe(false)
    expect(isAgentRestarting(new ApiError(404, 'not-found', 'Missing'))).toBe(false)
    expect(isAgentRestarting(new Error('network down'))).toBe(false)
    expect(isAgentRestarting(null)).toBe(false)
  })

  test('combines session and session-list restart channels cleanly', () => {
    let channels = initialRestartChannels
    expect(anyChannelRestarting(channels)).toBe(false)

    channels = setRestartChannel(channels, 'watch', true)
    expect(anyChannelRestarting(channels)).toBe(true)

    channels = setRestartChannel(channels, 'list', true)
    channels = setRestartChannel(channels, 'watch', false)
    expect(anyChannelRestarting(channels)).toBe(true)

    channels = setRestartChannel(channels, 'list', false)
    expect(anyChannelRestarting(channels)).toBe(false)

    // On `/` (no active sessionId), session-list restarting drives the notice; stale session loading flags are ignored.
    expect(isChatAgentRestarting(undefined, { status: 'loading', restarting: true }, false)).toBe(false)
    expect(isChatAgentRestarting(undefined, { status: 'loading' }, true)).toBe(true)

    // On `/s/:id`, either the active session or the session list can show the restarting notice.
    expect(isChatAgentRestarting('s1', { status: 'loading', restarting: true }, false)).toBe(true)
    expect(isChatAgentRestarting('s1', { status: 'ready', restarting: true }, false)).toBe(true)
    expect(isChatAgentRestarting('s1', { status: 'ready', restarting: false }, true)).toBe(true)
    expect(isChatAgentRestarting('s1', { status: 'ready', restarting: false }, false)).toBe(false)
    expect(isChatAgentRestarting('s1', { status: 'missing' }, false)).toBe(false)
  })

  test('provides bilingual restrained copy for restarting status', () => {
    expect(translate('en', 'status.agentRestarting')).toBe('Agent is restarting; will resume automatically')
    expect(translate('zh', 'status.agentRestarting')).toBe('Agent 正在重启，连接恢复后自动继续')
  })
})

describe('session sync restart recovery', () => {
  for (const frame of ['before', 'after'] as const) {
    test(`an open session stays missing when its queued frame runs ${frame} the deletion response`, async () => {
      const loads: Array<string> = []
      let queued: (() => void) | undefined
      const controller = createSessionSync({
        sessionId: 's1', signal: new AbortController().signal,
        first: Promise.resolve(makeSnapshot()),
        client: {
          async *events(): AsyncGenerator<StreamedRecord> {
            yield { record: { type: 'bangent_host', status: 'exited' } }
            yield { record: { type: 'bangent_reset' } }
          },
          async get() {
            if (frame === 'before') {queued?.()}
            throw new ApiError(404, 'not-found', 'Missing')
          },
          history: async () => ({ messages: [], before: null }),
          historyAfter: async () => ({ messages: [], after: null }),
        },
        schedule: publish => {queued ??= publish},
        onLoad: load => {loads.push(load.status)},
        onMoved: () => {},
      })
      await controller.start()
      expect(queued).toBeDefined()
      expect(loads).toContain('ready')
      expect(loads.at(-1)).toBe('missing')
      if (frame === 'after') {queued?.()}
      controller.restart()
      expect(loads.slice(loads.indexOf('missing'))).toEqual(['missing'])
    })
  }
  test('initial snapshot 503 pi-unavailable enters loading/restarting and clears automatically on recovery', async () => {
    const abort = new AbortController()
    const states: Array<SessionLoad> = []
    let getCalls = 0

    const client: SessionSyncClient = {
      async get() {
        getCalls++
        if (getCalls === 1) {throw piUnavailable()}
        return makeSnapshot('s1', '0:1')
      },
      async *events(): AsyncGenerator<StreamedRecord> {
        abort.abort()
        for (const item of [] as Array<StreamedRecord>) {yield item}
      },
      async history() {
        return { messages: [], before: null }
      },
      async historyAfter() {
        return { messages: [], after: null }
      },
    }

    const controller = createSessionSync({
      sessionId: 's1',
      client,
      signal: abort.signal,
      onLoad: (load) => states.push(load),
      onMoved: () => {},
      wait: async () => !abort.signal.aborted,
    })

    await controller.start()

    expect(getCalls).toBe(2)
    expect(states[0]).toEqual({ status: 'loading' })
    expect(states[1]).toEqual({ status: 'loading', restarting: true })
    expect(states[2]?.status).toBe('ready')
    if (states[2]?.status === 'ready') {
      expect(states[2].restarting).toBe(false)
    }
  })

  test('open session SSE 503 pi-unavailable preserves ready view, marks restarting, resets cursor, and clears on snapshot recovery', async () => {
    const abort = new AbortController()
    const states: Array<SessionLoad> = []
    let getCalls = 0
    let eventCalls = 0

    const client: SessionSyncClient = {
      async get() {
        getCalls++
        if (getCalls === 2) {throw piUnavailable()}
        return makeSnapshot('s1', `0:${getCalls}`)
      },
      async *events(): AsyncGenerator<StreamedRecord> {
        eventCalls++
        if (eventCalls === 1) {
          throw piUnavailable()
        }
        abort.abort()
        for (const item of [] as Array<StreamedRecord>) {yield item}
      },
      async history() {
        return { messages: [], before: null }
      },
      async historyAfter() {
        return { messages: [], after: null }
      },
    }

    const controller = createSessionSync({
      sessionId: 's1',
      client,
      signal: abort.signal,
      onLoad: (load) => states.push(load),
      onMoved: () => {},
      wait: async () => !abort.signal.aborted,
    })

    await controller.start()

    expect(getCalls).toBe(3)
    expect(eventCalls).toBe(2)
    const readyStates = states.filter((entry): entry is Extract<SessionLoad, { status: 'ready' }> => entry.status === 'ready')
    expect(readyStates.map((entry) => entry.restarting)).toEqual([false, true, true, false])
  })

  test('generic non-pi-unavailable 503 does not show agent restarting notice', async () => {
    const abort = new AbortController()
    const states: Array<SessionLoad> = []
    let getCalls = 0

    const client: SessionSyncClient = {
      async get() {
        getCalls++
        if (getCalls === 1) {throw new ApiError(503, 'unknown', 'Gateway unavailable')}
        abort.abort()
        return makeSnapshot('s1', null)
      },
      async *events(): AsyncGenerator<StreamedRecord> {
        for (const item of [] as Array<StreamedRecord>) {yield item}
      },
      async history() {
        return { messages: [], before: null }
      },
      async historyAfter() {
        return { messages: [], after: null }
      },
    }

    const controller = createSessionSync({
      sessionId: 's1',
      client,
      signal: abort.signal,
      onLoad: (load) => states.push(load),
      onMoved: () => {},
      wait: async () => !abort.signal.aborted,
    })

    await controller.start()
    expect(states).toEqual([{ status: 'loading' }, { status: 'loading' }])
  })
})

describe('session list restart recovery', () => {
  test('watchSessionListLoop enters restarting quietly on 503 pi-unavailable and clears on ready', async () => {
    const abort = new AbortController()
    const restartingTrace: Array<boolean> = []
    const errors: Array<unknown> = []
    let readyCount = 0
    let attempts = 0

    await watchSessionListLoop({
      async *watch(): AsyncGenerator<SessionListEvent> {
        attempts++
        if (attempts <= 2) {throw piUnavailable()}
        yield { type: 'ready' }
        abort.abort()
      },
      signal: abort.signal,
      onReady: () => { readyCount++ },
      onEvent: () => {},
      onRestarting: (value) => restartingTrace.push(value),
      onError: (error) => errors.push(error),
      wait: async () => !abort.signal.aborted,
    })

    expect(attempts).toBe(3)
    expect(readyCount).toBe(1)
    expect(errors).toEqual([])
    expect(restartingTrace).toEqual([true, true, false])
  })

  test('watchSessionListLoop reports non-restarting errors without sticking in restarting mode', async () => {
    const abort = new AbortController()
    const restartingTrace: Array<boolean> = []
    const errors: Array<unknown> = []
    const boom = new ApiError(500, 'internal', 'Boom')

    await watchSessionListLoop({
      watch(): AsyncIterable<SessionListEvent> {
        return {
          [Symbol.asyncIterator]() {
            return {
              next: () => Promise.reject(boom),
            }
          },
        }
      },
      signal: abort.signal,
      onReady: () => {},
      onEvent: () => {},
      onRestarting: (value) => restartingTrace.push(value),
      onError: (error) => {
        errors.push(error)
        abort.abort()
      },
      wait: async () => !abort.signal.aborted,
    })

    expect(errors).toEqual([boom])
    expect(restartingTrace).toEqual([false])
  })

  test('retryWhileAgentRestarting retries 503 pi-unavailable until recovery and clears restarting flag', async () => {
    const abort = new AbortController()
    const restartingTrace: Array<boolean> = []
    let calls = 0

    const result = await retryWhileAgentRestarting(
      async () => {
        calls++
        if (calls <= 2) {throw piUnavailable()}
        return { sessions: ['ok'] }
      },
      {
        signal: abort.signal,
        onRestarting: (value) => restartingTrace.push(value),
        wait: async () => !abort.signal.aborted,
      },
    )

    expect(calls).toBe(3)
    expect(result).toEqual({ ok: true, value: { sessions: ['ok'] } })
    expect(restartingTrace).toEqual([true, true, false])
  })
})
