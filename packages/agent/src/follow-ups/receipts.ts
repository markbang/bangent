import { parseSessionEntries } from '@earendil-works/pi-coding-agent'
import { readFileSync } from 'node:fs'
import type { LiveSession } from '../pi/live-session'

export function matchesDelivery(details: unknown, delivery: string) {
  return details === delivery || (!!details && typeof details === 'object' && 'delivery' in details && details.delivery === delivery)
}

export function hasReceipt(entries: ReadonlyArray<{ type: string; customType?: string; details?: unknown }>, delivery: string) {
  return entries.some(entry => entry.type === 'custom_message' && entry.customType === 'bangent-follow-up' && matchesDelivery(entry.details, delivery))
}

// Only consult a cold transcript for a possible interrupted append. Listing schedules never starts Pi.
export function receipts(file: string | undefined, live?: LiveSession) {
  let saved: ReturnType<typeof parseSessionEntries> | undefined
  return (delivery: string) => {
    if (live && live.sessionFile === file) {return live.hasFollowUp(delivery)}
    if (!file) {throw new Error('Missing follow-up transcript.')}
    saved ??= parseSessionEntries(readFileSync(file, 'utf8'))
    return hasReceipt(saved, delivery)
  }
}
