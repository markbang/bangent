import { expect, test } from 'bun:test'
import { createClient } from '../src'

test('only an opted-in compact v2 reader requests collections on snapshots, history and reconnect', async () => {
  for (const collections of [undefined, true]) {
    const queries: Array<URLSearchParams> = []
    const client = createClient({ collections, fetch: input => {
      queries.push(new URL(input, 'http://localhost').searchParams)
      return Promise.resolve(Response.json({}))
    } }).sessions
    const capable = { compact: true, openUI: 2 } as const
    await client.get('s', capable)
    await client.history('s', 'a', capable)
    await client.historyAfter('s', 'b', capable)
    await client.events('s', 'c', capable).next()
    await client.get('s', { compact: true, openUI: true })
    await client.get('s', { openUI: 2 })
    await client.get('s', { compact: true })
    expect(queries.map(q => q.getAll('collections'))).toEqual(queries.map((_, i) => collections && i < 4 ? ['1'] : []))
  }
})
