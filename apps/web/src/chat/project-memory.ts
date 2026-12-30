import { isSessionPage } from '@bangent/sdk'
import type { ChangeProjectMemory, MemoryExcerpt, ProjectMemoryResult } from '@bangent/sdk'

export type Inventory = { revision: string; summary: string; sources: Array<MemoryExcerpt> }
export type Choice = MemoryExcerpt | 'clear'

// The write acts on an entire conversation, even if it contributed several extractions.
export function inventory(result: ProjectMemoryResult): Inventory | 'empty' | 'untrusted' {
  if (result.status === 'empty' || result.status === 'untrusted') {return result.status}
  const { revision, memory } = result
  if (result.status !== 'available' || !revision || typeof revision !== 'string' || typeof memory.summary !== 'string' ||
    !Array.isArray(memory.sources) || !memory.sources.length) {throw new Error('Missing project memory')}
  const bySource = new Map<string, MemoryExcerpt>()
  for (const item of memory.sources) {
    if (typeof item.source !== 'string' || !isSessionPage(item.source) || item.source.endsWith('/') || typeof item.excerpt !== 'string' ||
      (item.title !== undefined && typeof item.title !== 'string')) {throw new Error('Invalid memory source')}
    const previous = bySource.get(item.source)
    if (previous) {previous.excerpt += `\n${item.excerpt}`}
    else {bySource.set(item.source, { ...item })}
  }
  return { revision, summary: memory.summary, sources: [...bySource.values()] }
}

export function memoryChange(view: Inventory, choice: Choice): ChangeProjectMemory {
  const { revision } = view
  if (choice === 'clear') {return { revision, confirmed: true, action: 'clear' }}
  if (!view.sources.includes(choice)) {throw new Error('Unreviewed memory')}
  return { revision, confirmed: true, action: 'forget', source: choice.source }
}

export function memoryReceipt(result: ProjectMemoryResult, change: ChangeProjectMemory) {
  const next = inventory(result)
  if (next === 'empty') {return next}
  if (next === 'untrusted' || change.action === 'clear' || next.summary || next.revision === change.revision ||
    next.sources.some(item => item.source === change.source)) {throw new Error('Unconfirmed memory change')}
  return next
}
