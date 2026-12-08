import { ApiError } from './client'

/**
 * Sending one submission (a prompt or a `!` command) until the server answers. The agent records every submission it takes
 * under its request id (ADR 0031), so resending the same id is always safe: a repeat is answered, never run twice. Every
 * client follows these rules; `test/delivery-scenarios.json` is the contract each client's tests replay.
 */

/** The waits before each resend, in milliseconds. Their count is how many resends follow the first attempt. */
export const deliveryBackoff: ReadonlyArray<number> = [500, 1000, 2000, 4000]

export type Delivery<T> =
  /** The server answered, or the session's receipts show the submission was taken. `answer` is absent in the second case. */
  | { status: 'delivered'; answer?: T }
  /** The server read the submission and said no. The same submission would get the same answer. */
  | { status: 'refused'; error: ApiError }
  /** No answer after every attempt. The submission may or may not have been taken; resending the same id later is safe. */
  | { status: 'undelivered'; error: unknown }

export type DeliveryOptions = {
  backoff?: ReadonlyArray<number>
  /** True once the session's receipts include this submission. */
  received?: () => boolean
  sleep?: (ms: number) => Promise<void>
}

/**
 * A definite no: a 401, or a 4xx that carries the server's error body, except 408 and 429, which ask to try again later. A
 * 4xx without that body came from something in between, not from bangent, and says nothing about the submission.
 */
export function isRefusal(error: unknown): error is ApiError {
  if (!(error instanceof ApiError)) {return false}
  if (error.status === 401) {return true}
  return error.body !== undefined && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429
}

const wait = (ms: number) => new Promise<void>((resolve) => {
  setTimeout(resolve, ms)
})

/** Runs `attempt` until the server answers it, it is refused, or the attempts run out. */
export async function deliver<T>(attempt: () => Promise<T>, { backoff = deliveryBackoff, received = () => false, sleep = wait }: DeliveryOptions = {}): Promise<Delivery<T>> {
  let lastError: unknown
  for (let index = 0; index <= backoff.length; index++) {
    if (index > 0) {await sleep(backoff[index - 1] ?? 0)}
    if (received()) {return { status: 'delivered' }}
    try {
      return { status: 'delivered', answer: await attempt() }
    } catch (error) {
      if (isRefusal(error)) {return received() ? { status: 'delivered' } : { status: 'refused', error }}
      lastError = error
    }
  }
  return received() ? { status: 'delivered' } : { status: 'undelivered', error: lastError }
}
