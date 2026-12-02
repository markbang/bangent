type Entry = { value?: unknown; at: number; pending?: Promise<unknown> }

const entries = new Map<string, Entry>()

/** The last answer stored under `key`, stale or not, so a page can render it while it asks again. */
export function peek<T>(key: string): T | undefined {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The map erases the key's value type; the caller names it.
  return entries.get(key)?.value as T | undefined
}

/** Drops cached answers whose key starts with `prefix`. */
export function forget(prefix: string): void {
  for (const key of entries.keys()) {
    if (key.startsWith(prefix)) {entries.delete(key)}
  }
}

/** Stores `value` as the current answer, after a write that already returned it. */
export function remember<T>(key: string, value: T): void {
  entries.set(key, { value, at: Date.now() })
}

/**
 * The answer cached under `key` when it is younger than `maxAgeMs`; otherwise loads it. Concurrent callers share one
 * request, and a failed load leaves the last answer in place. Returns a promise even on a cache hit so callers have one path.
 */
export function cached<T>(key: string, load: () => Promise<T>, maxAgeMs: number): Promise<T> {
  const entry = entries.get(key)
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The map erases the key's value type; the caller names it.
  if (entry?.pending) {return entry.pending as Promise<T>}
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Same erasure: a hit returns what the loader produced.
  if (entry !== undefined && Date.now() - entry.at < maxAgeMs) {return Promise.resolve(entry.value as T)}
  const next: Entry = { value: entry?.value, at: entry?.at ?? 0 }
  const pending = Promise.resolve().then(load).then(
    (value) => {
      if (entries.get(key) === next) {entries.set(key, { value, at: Date.now() })}
      return value
    },
    (error: unknown) => {
      if (entries.get(key) === next) {
        if (entry === undefined) {entries.delete(key)}
        else {entries.set(key, entry)}
      }
      throw error
    },
  )
  next.pending = pending
  entries.set(key, next)
  return pending
}
