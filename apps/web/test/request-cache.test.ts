import { describe, expect, test } from 'bun:test'
import { cached, forget, peek, remember } from '../src/request-cache'

/** The error a promise rejects with, so a test can assert on it without `await expect`. */
async function rejection(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise
  } catch (error) {
    if (error instanceof Error) {return error}
    throw error
  }
  throw new Error('Expected the promise to reject.')
}

describe('request cache', () => {
  test('loads once within the max age', async () => {
    let loads = 0
    const load = async () => {
      loads++
      return `answer ${loads}`
    }
    expect(await cached('once', load, 1000)).toBe('answer 1')
    expect(await cached('once', load, 1000)).toBe('answer 1')
    expect(loads).toBe(1)
    expect(peek<string>('once')).toBe('answer 1')
  })

  test('shares one request between concurrent callers', async () => {
    let loads = 0
    const deferred = Promise.withResolvers<string>()
    const load = () => {
      loads++
      return deferred.promise
    }
    const first = cached('shared', load, 1000)
    const second = cached('shared', load, 1000)
    deferred.resolve('answer')
    expect(await Promise.all([first, second])).toEqual(['answer', 'answer'])
    expect(loads).toBe(1)
  })

  test('loads again once the answer is older than the max age', async () => {
    let loads = 0
    const load = async () => {
      loads++
      return loads
    }
    expect(await cached('stale', load, 0)).toBe(1)
    expect(await cached('stale', load, 0)).toBe(2)
  })

  test('forget drops every key with the prefix', async () => {
    let loads = 0
    const load = async () => {
      loads++
      return loads
    }
    await cached('session:a:models', load, 1000)
    await cached('session:a:commands', load, 1000)
    await cached('session:b:models', load, 1000)
    forget('session:a:')
    expect(peek('session:a:models')).toBeUndefined()
    expect(peek('session:b:models')).toBe(3)
  })

  test('a pending load cannot repopulate a forgotten key', async () => {
    const deferred = Promise.withResolvers<string>()
    const pending = cached('forgotten:pending', () => deferred.promise, 1000)
    forget('forgotten:')
    deferred.resolve('old')
    expect(await pending).toBe('old')
    expect(peek('forgotten:pending')).toBeUndefined()
  })

  test.each([true, false])('a pending load cannot overwrite a newer write (succeeds: %s)', async (succeeds) => {
    const key = `remembered:${succeeds}`
    remember(key, 'previous')
    const deferred = Promise.withResolvers<string>()
    const pending = cached(key, () => deferred.promise, 0)
    remember(key, 'new')
    if (succeeds) {
      deferred.resolve('old')
      expect(await pending).toBe('old')
    } else {
      const failed = rejection(pending)
      deferred.reject(new Error('offline'))
      expect((await failed).message).toBe('offline')
    }
    expect(peek(key)).toBe('new')
  })

  test('a failed load is not cached and leaves the previous answer in place', async () => {
    let loads = 0
    const load = async () => {
      loads++
      if (loads === 2) {throw new Error('offline')}
      return loads
    }
    expect(await cached('failure', load, 1000)).toBe(1)
    expect(await rejection(cached('failure', load, 0))).toBeInstanceOf(Error)
    expect(peek('failure')).toBe(1)
    expect(await cached('failure', load, 0)).toBe(3)
  })

  test('a first failed load leaves no entry', async () => {
    expect(await rejection(cached('empty', async () => { throw new Error('offline') }, 1000))).toBeInstanceOf(Error)
    expect(peek('empty')).toBeUndefined()
  })

  test('a load that throws before returning a promise fails the same way', async () => {
    expect(await rejection(cached('sync', () => { throw new Error('offline') }, 1000))).toBeInstanceOf(Error)
    expect(peek('sync')).toBeUndefined()
  })
})
