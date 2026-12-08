import { describe, expect, test } from 'bun:test'
import { ApiError } from '../src/client'
import { deliver, deliveryBackoff } from '../src/delivery'
import contract from './delivery-scenarios.json'

type Attempt = { answer?: boolean; network?: boolean; status?: number; code?: string }
type Scenario = { name: string; attempts: Array<Attempt>; receivedAfter?: number; expect: { status: string; attempts: number; waits: Array<number>; code?: string } }

const scenarios: Array<Scenario> = contract.scenarios

function outcome(attempt: Attempt | undefined): Promise<string> {
  if (attempt?.answer) {return Promise.resolve('answer')}
  if (attempt?.status !== undefined) {
    const body = attempt.code === undefined ? undefined : { error: { code: attempt.code, message: attempt.code } }
    return Promise.reject(new ApiError(attempt.status, attempt.code ?? `http-${attempt.status}`, attempt.code ?? 'error', body))
  }
  return Promise.reject(new TypeError('Failed to fetch'))
}

describe('the delivery contract every client replays', () => {
  test('its backoff is the SDK default', () => {
    expect(contract.backoff).toEqual([...deliveryBackoff])
  })

  for (const scenario of scenarios) {
    test(scenario.name, async () => {
      let made = 0
      const waits: Array<number> = []
      const result = await deliver(() => outcome(scenario.attempts[made++]), {
        backoff: contract.backoff,
        received: () => scenario.receivedAfter !== undefined && made >= scenario.receivedAfter,
        sleep: async (ms) => {waits.push(ms)},
      })
      expect(result.status).toBe(scenario.expect.status)
      expect(made).toBe(scenario.expect.attempts)
      expect(waits).toEqual(scenario.expect.waits)
      if (scenario.expect.code !== undefined) {expect(result.status === 'refused' && result.error.code).toBe(scenario.expect.code)}
    })
  }
})
