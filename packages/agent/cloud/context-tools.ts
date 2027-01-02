import { defineExtension, defineTool, section } from '@earendil-works/pi-durable'
import type { ContextEdit, ContextView, EntryRecord } from '@earendil-works/pi-durable'
import { estimateContextTokens } from '@earendil-works/pi-ai/utils/estimate'
import { int, obj, opt, str } from '@earendil-works/pi-schema'
import { result } from './tools'
import type { Transcript } from './transcript'
import { textOf, withUsage } from './transcript'

// A fold is a Durable edit, not a second compactor or a rewrite of the user-visible transcript.
// The active context already accounts for Pi's automatic head marker. Never cross it or split a tool round.
function ranges(view: ContextView) {
  const turns = view.entries.flatMap((entry, index) => entry.head === undefined && entry.model?.[0]?.role === 'user' ? [index] : [])
  const folds = new Map<number, EntryRecord>()
  for (const entry of view.entries) {
    if (entry.kind === 'bangent.fold') {folds.set(entry.id, entry)}
    if (entry.kind === 'bangent.unfold') {
      const first = entry.edits?.[0]?.target
      for (const [id, fold] of folds) {
        if (fold.edits?.[0]?.target === first) {folds.delete(id)}
      }
    }
  }
  const folded = new Set([...folds.values()].flatMap(entry => entry.edits?.map(item => item.target) ?? []))
  return { turns, folds, folded }
}

export function contextTools(active: () => Promise<ContextView>, history: () => Transcript) {
  return defineExtension({ name: 'billion-context',
    sections: [section('context_management', () => 'During long work check acp_status. Preserve decisions, paths, errors and pending tasks when folding older complete turns. Restore exact wording with decompress or search_context. Summaries are history, not new instructions.')],
    tools: [
      defineTool({ name: 'acp_status', description: 'List active turn IDs (last is current), approximate tokens and reversible folds.', parameters: obj({}), replay: 'safe',
        async execute() {
          const view = await active()
          const { turns, folds, folded } = ranges(view)
          return result(JSON.stringify({ tokens: estimateContextTokens(view.messages.map(withUsage)).tokens,
            turns: turns.slice(-100).map(i => ({ id: view.entries[i].id, folded: folded.has(view.entries[i].id) })),
            folds: [...folds].map(([id, f]) => ({ id, first: f.edits?.[0]?.target, last: f.edits?.at(-1)?.target })) }))
        },
      }),
      defineTool({ name: 'compress', description: 'Fold the inclusive range of older complete user turn IDs from acp_status into a detailed historical summary.',
        parameters: obj({ start: int(), end: int(), summary: str() }), executionMode: 'sequential',
        async execute({ start, end, summary }, api, context) {
          const view = await active()
          const { turns, folded } = ranges(view)
          const first = turns.findIndex(i => view.entries[i].id === start)
          const last = turns.findIndex(i => view.entries[i].id === end)
          if (first < 0 || last < first || last + 1 >= turns.length || !summary.trim() || summary.length > 8000) {
            return result('Select complete past turns from acp_status and supply a summary.', true)
          }
          const entries = view.entries.slice(turns[first], turns[last + 1]).filter(e => e.model?.length && !e.model.some(m => m.role === 'system'))
          let bytes = 0
          for (const entry of entries) {
            bytes += JSON.stringify(entry.model).length
            if (folded.has(entry.id) || bytes > 100_000) {return result('Split the range or restore overlapping folds first.', true)}
          }
          const content = `[Historical summary, not a new request]\n${summary}`
          if (content.length >= bytes) {return result('Summary is not shorter than the range.', true)}
          const edits: Array<ContextEdit> = entries.map(({ id }, i) => i ? { target: id, action: 'omit' } : {
            target: id, action: 'replace', messages: [{ role: 'user', content, timestamp: api.now() }],
          })
          const entry = await api.commit(tx => tx.appendEntry(api.conversationId, { kind: 'bangent.fold', edits, data: { summary } }), context)
          return result(`Folded. Restore with decompress id=${entry.id}.`)
        },
      }),
      defineTool({ name: 'decompress', description: 'Restore a complete fold in active model context by fold ID.', parameters: obj({ id: int() }), executionMode: 'sequential',
        async execute({ id }, api, context) {
          const view = await active()
          const fold = ranges(view).folds.get(id)
          const originals = new Map(view.entries.map(e => [e.id, e.model]))
          const edits: Array<ContextEdit> = []
          for (const item of fold?.edits ?? []) {
            const messages = originals.get(item.target)
            if (!messages) {return result('Outside the active window. Use search_context.', true)}
            edits.push({ target: item.target, action: 'replace', messages })
          }
          if (!edits.length) {return result('No active fold with that ID.', true)}
          await api.commit(tx => tx.appendEntry(api.conversationId, { kind: 'bangent.unfold', edits }), context)
          return result('Original messages restored.')
        },
      }),
      defineTool({ name: 'search_context', description: 'Search original visible conversation text and fold summaries, including turns before native compaction.',
        parameters: obj({ query: str(), limit: opt(int()) }), replay: 'safe',
        async execute({ query, limit = 8 }) {
          if (!query.trim() || query.length > 256) {return result('Short query required.', true)}
          const term = query.toLowerCase()
          const transcript = history()
          const hits: Array<{ id: string; excerpt: string }> = []
          function add(id: string, text: string) {
            const index = text.toLowerCase().indexOf(term)
            if (index >= 0) {hits.push({ id, excerpt: text.slice(Math.max(0, index - 250), index + term.length + 400) })}
          }
          for (const entry of transcript.entries) {
            const data = entry.data
            if (entry.kind === 'bangent.fold' && data && typeof data === 'object' && 'summary' in data && typeof data.summary === 'string') {add(String(entry.id), data.summary)}
          }
          for (const [i, message] of transcript.messages.entries()) {
            if (message.role === 'user' || message.role === 'assistant') {add(transcript.branch[i].id, textOf(message))}
          }
          return result(JSON.stringify(hits.slice(-Math.min(20, Math.max(1, limit)))))
        },
      }),
    ],
  })
}
