import { formatCursor, messageCount, messageSpan, parseCursor } from '@bangent/sdk'
import type { Cursor, SessionHistory } from '@bangent/sdk'
import type { api } from '../api'

export type ReadingPosition = { id: string; offset: number }
export type ReadingPage = { base: number; messages: SessionHistory['messages'] }
type StorageAccess = Pick<Storage, 'getItem' | 'setItem'>
type Entry = [string, ReadingPosition]

const storageKey = (scope: string) => `bangent:reading-position:v2:${scope}`

export function clearReadingPositions(scope: string) {
  try {window.localStorage.removeItem(storageKey(scope))} catch { /* Storage can be disabled. */ }
}
const limit = 32
const maxOffset = 10_000_000

export function readingIndex(id: string): number | undefined {
  const match = /^m(0|[1-9]\d{0,13})(?::(?:\d{1,6}|aborted|error))?$/.exec(id)
  return match ? Number(match[1]) : undefined
}

function parseEntries(storage: StorageAccess, key: string): Array<Entry> {
  const raw = storage.getItem(key)
  if (!raw || raw.length > 12_000) {return []}
  let value: unknown
  try {value = JSON.parse(raw)} catch {return []}
  if (!Array.isArray(value) || value.length > limit) {return []}
  return value.flatMap((entry): Array<Entry> => {
    if (!Array.isArray(entry) || entry.length !== 2) {return []}
    const [key, position] = entry as ReadonlyArray<unknown>
    if (typeof key !== 'string' || !/^[a-f0-9]{64}:[\w-]{1,64}:[\w-]{1,64}$/.test(key)
      || position === null || typeof position !== 'object' || !('id' in position) || !('offset' in position)) {return []}
    const { id, offset } = position
    if (typeof id !== 'string' || readingIndex(id) === undefined || typeof offset !== 'number'
      || !Number.isInteger(offset) || Math.abs(offset) > maxOffset) {return []}
    return [[key, { id, offset }]]
  })
}

export function readingKey(owner: string | undefined, session: string | undefined, revision: string | undefined) {
  if (!owner || !session || !revision || !/^[a-f0-9]{64}$/.test(owner)
    || !/^[\w-]{1,64}$/.test(session) || !/^[\w-]{1,64}$/.test(revision)) {return undefined}
  return `${owner}:${session}:${revision}`
}

export function readPosition(key: string, storage: () => StorageAccess = () => window.localStorage): ReadingPosition | undefined {
  try {return parseEntries(storage(), storageKey(key.slice(0, 64))).find(([id]) => id === key)?.[1]} catch {return undefined}
}

export function writePosition(key: string, position: ReadingPosition | undefined, storage: () => StorageAccess = () => window.localStorage): void {
  try {
    const target = storage()
    const bucket = storageKey(key.slice(0, 64))
    const entries = parseEntries(target, bucket)
    const previous = entries.find(([id]) => id === key)?.[1]
    if (previous?.id === position?.id && previous?.offset === position?.offset) {return}
    const remaining = entries.filter(([id]) => id !== key)
    if (position) {remaining.push([key, position])}
    target.setItem(bucket, JSON.stringify(remaining.slice(-limit)))
  } catch { /* Reading does not depend on storage availability. */ }
}

const attribute = 'data-reading-anchor'

/** A saved row and its top edge relative to this scrollport (negative when part of the row is already above it). */
export function measurePosition(node: HTMLElement): ReadingPosition | undefined {
  const rows = node.querySelectorAll<HTMLElement>(`[${attribute}]`)
  if (rows.length === 0) {return undefined}
  const top = node.getBoundingClientRect().top
  let lo = 0
  let hi = rows.length
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (rows[mid].getBoundingClientRect().bottom <= top) {lo = mid + 1}
    else {hi = mid}
  }
  const row = rows[lo]
  const rect = row?.getBoundingClientRect()
  if (!rect || rect.top >= top + node.clientHeight) {return undefined}
  const id = row.getAttribute(attribute)
  const offset = Math.round(rect.top - top)
  return id && Math.abs(offset) <= maxOffset ? { id, offset } : undefined
}

export function scrollTopForPosition(node: HTMLElement, position: ReadingPosition): number | undefined {
  if (readingIndex(position.id) === undefined) {return undefined}
  const row = node.querySelector<HTMLElement>(`[${attribute}="${position.id}"]`)
  if (!row) {return undefined}
  return node.scrollTop + row.getBoundingClientRect().top - node.getBoundingClientRect().top - position.offset
}

export function pagePrefix(messages: ReadingPage['messages'], span: number) {
  let end = 0
  while (end < messages.length && span > 0) {
    span -= messageSpan(messages[end++])
  }
  return messages.slice(0, end)
}

export async function readCompactPage(
  client: Pick<typeof api.sessions, 'history'>, session: string, revision: string, boundary: Cursor, signal: AbortSignal,
): Promise<ReadingPage | undefined> {
  const page = await client.history(session, formatCursor(boundary), { compact: true, openUI: 2, folded: true, traceEpoch: revision, signal })
  signal.throwIfAborted()
  const base = boundary.seq - messageCount(page.messages)
  const before = page.before === null ? undefined : parseCursor(page.before)
  if (base < 0 || base >= boundary.seq || (base === 0 ? page.before !== null : before?.seq !== base || before.epoch !== boundary.epoch)) {return undefined}
  return { base, messages: page.messages }
}

/** A window never starts on a tool result: it renders inside the call before it. */
export function fromCall(page: ReadingPage): ReadingPage {
  const lead = page.messages.findIndex((message) => message.role !== 'toolResult')
  return lead <= 0 ? page : { base: page.base + lead, messages: page.messages.slice(lead) }
}

/** One compact page read forward from just before the saved message, so the reader has the conversation below them. */
export async function readReadingPage(
  client: Pick<typeof api.sessions, 'historyAfter'>, session: string, revision: string, snapshotBefore: string,
  index: number, signal: AbortSignal,
): Promise<ReadingPage | undefined> {
  const boundary = parseCursor(snapshotBefore)
  if (!boundary || index >= boundary.seq) {return undefined}
  const from = Math.max(0, index - 1)
  const page = await client.historyAfter(session, formatCursor({ epoch: boundary.epoch, seq: from }), { compact: true, openUI: 2, folded: true, traceEpoch: revision, signal })
  signal.throwIfAborted()
  const restored = fromCall({ base: page.start ?? from, messages: page.messages })
  return restored.base <= index && index < restored.base + messageCount(restored.messages) ? restored : undefined
}
