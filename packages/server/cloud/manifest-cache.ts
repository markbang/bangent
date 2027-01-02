import type { Entry } from './workspace'

export type Change = { path: string; before?: Entry; after?: Entry }
export type Checkout = { version: number; token: string; files: Array<Entry>; removed?: Array<string> }

export function same(a?: Entry, b?: Entry) {
  return a?.hash === b?.hash && a?.size === b?.size && !!a?.executable === !!b?.executable
}

function decode(changes: string) {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only checkout() and advance() write the internal patch.
  return JSON.parse(changes) as Array<Change>
}

// One bounded row survives isolate eviction. Never trust a token across a
// version gap (e.g. a deployment rollback writing the previous schema).
export function checkout(sql: SqlStorage, version: number, since: string | undefined, full: () => Array<Entry>): Checkout {
  const previous =
    since &&
    sql.exec<{ changes: string }>('SELECT changes FROM workspace_state WHERE version=? AND token=?', version, since).toArray()[0]
  const token = crypto.randomUUID()
  const result: Checkout = { version, token, files: [] }
  if (previous) {
    result.removed = []
    for (const { path, after } of decode(previous.changes)) {
      if (after) {
        result.files.push(after)
      } else {
        result.removed.push(path)
      }
    }
  } else {
    result.files = full()
  }
  sql.exec("UPDATE workspace_state SET token=?,changes='[]' WHERE version=?", token, version)
  return result
}

// Advance atomically with head. Fold changes against the checkout, not against
// the last commit: adding then removing a file must disappear from the delta.
export function advance(sql: SqlStorage, base: number, changes: Array<Change>) {
  const previous =
    changes.length &&
    sql.exec<{ changes: string }>('SELECT changes FROM workspace_state WHERE version=? AND token IS NOT NULL', base).toArray()[0]
  if (!previous) {
    sql.exec('UPDATE workspace_state SET version=? WHERE version=?', base + 1, base)
    return
  }
  const pending = new Map<string, Change>()
  for (const change of decode(previous.changes)) {
    pending.set(change.path, change)
  }
  for (const { path, before, after } of changes) {
    const old = pending.get(path)
    const original = old ? old.before : before
    if (same(original, after)) {
      pending.delete(path)
    } else {
      pending.set(path, { path, before: original, after })
    }
    if (pending.size > 256) {
      break
    }
  }
  const patch = pending.size <= 256 && JSON.stringify([...pending.values()])
  if (patch && patch.length <= 32_768) {
    sql.exec('UPDATE workspace_state SET version=?,changes=?', base + 1, patch)
  } else {
    sql.exec('UPDATE workspace_state SET version=?,token=NULL,changes=NULL', base + 1)
  }
}

// SQLite BINARY orders UTF-8 by code point, not JS UTF-16 code unit.
function compare(a: Entry, b: Entry) {
  const left = a.path,
    right = b.path
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    if (left[i] !== right[i]) {
      return Number(left.codePointAt(i)) - Number(right.codePointAt(i))
    }
  }
  return left.length - right.length
}

// Legacy checkout and substring searches share one bounded in-memory manifest.
// Exceeding the cap doesn't affect checkoutDelta's independent patch window.
const limit = 4_000_000
export class ManifestCache {
  private files?: Map<string, Entry>
  private ordered?: Array<Entry>
  private units = 0;

  *entries(load: () => Iterable<Entry>) {
    if (this.files) {
      this.ordered ??= [...this.files.values()].sort(compare)
      yield* this.ordered
      return
    }
    let files: Map<string, Entry> | undefined = new Map()
    let units = 0
    for (const file of load()) {
      units += file.path.length + 128
      if (units > limit) {
        files = undefined
      }
      files?.set(file.path, file)
      yield file
    }
    this.files = files
    this.units = units
  }

  publish(changes: Array<Change>) {
    if (!this.files || !changes.length) {
      return
    }
    this.ordered = undefined
    for (const { path, before, after } of changes) {
      if (!before || !after) {
        this.units += (after ? 1 : -1) * (path.length + 128)
      }
      if (this.units > limit) {
        this.files = undefined
        return
      }
      if (after) {
        this.files.set(path, after)
      } else {
        this.files.delete(path)
      }
    }
  }
}
