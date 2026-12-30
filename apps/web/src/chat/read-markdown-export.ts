import { createClient, createSessionView, parseCursor } from '@bangent/sdk'
import type { AgentMessage, ClientOptions, ToolRun } from '@bangent/sdk'
import { apiFetch } from '../api-fetch'
import type { Translate } from '../i18n/translate'
import { combineAbortSignals } from './combine-abort-signals'
import { readablePrompt } from './memory-text'
import { exportMarkdownFilename, formatSessionMarkdown } from './export-markdown'

const maxPages = 64
const maxBytes = 8 * 1024 * 1024
const maxTimeMs = 30_000

export class ExportReadError extends Error {
  constructor(readonly reason: 'unavailable' | 'changed' | 'limit') {
    super(reason)
  }
}

const yieldToBrowser = () => new Promise<void>((resolve) => { setTimeout(resolve, 0) })

export async function readMarkdownExport(
  sessionId: string,
  t: Translate,
  signal: AbortSignal,
  fetch: NonNullable<ClientOptions['fetch']> = apiFetch,
) {
  const timeout = new AbortController()
  const limit = new ExportReadError('limit')
  const deadline = performance.now() + maxTimeMs
  const { signal: readSignal, dispose } = combineAbortSignals(signal, timeout.signal)
  const timer = setTimeout(() => timeout.abort(limit), maxTimeMs)
  const check = () => {
    readSignal.throwIfAborted()
    if (performance.now() >= deadline) {throw limit}
  }
  let bytes = 0
  const sessions = createClient({ fetch: async (url, init) => {
    check()
    const response = await fetch(url, { ...init, cache: 'no-store' })
    if (!response.body) {return response}
    const bounded = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, stream) {
        bytes += chunk.byteLength
        if (bytes > maxBytes) {throw limit}
        check()
        stream.enqueue(chunk)
      },
    }))
    return new Response(bounded, { status: response.status, headers: response.headers })
  } }).sessions

  try {
    const { view, history, cursor, traceEpoch, trust, session } = await sessions.get(sessionId, { compact: true, signal: readSignal })
    check()
    const epoch = cursor === null ? undefined : parseCursor(cursor)?.epoch
    if (!traceEpoch || !epoch || trust || view.host.status !== 'running') {throw new ExportReadError('unavailable')}
    if (session.id !== sessionId || !Array.isArray(view.messages)) {throw new ExportReadError('changed')}
    const pages: Array<Array<AgentMessage>> = [view.messages]
    let before = history.before
    while (before !== null) {
      check()
      if (pages.length === maxPages) {throw limit}
      const end = parseCursor(before)
      if (!end || end.epoch !== epoch || end.seq <= 0 || pages.at(-1)?.length === 0) {throw new ExportReadError('changed')}
      const page = await sessions.history(sessionId, before, { compact: true, traceEpoch, signal: readSignal })
      check()
      if (!Array.isArray(page.messages)) {throw new ExportReadError('changed')}
      const count = page.messages.length
      const start = end.seq - count
      const next = page.before === null ? undefined : parseCursor(page.before)
      if (count === 0 || start < 0 || (start === 0 ? page.before !== null : next?.seq !== start || next.epoch !== epoch)) {
        throw new ExportReadError('changed')
      }
      pages.push(page.messages)
      before = page.before
    }

    await yieldToBrowser()
    check()
    const messages = pages.reverse().flat()
    const savedView = createSessionView({ messages })
    // Keep timing for completed calls from this snapshot, not live output, arguments, or a streaming reply.
    const timings = new Map<string, ToolRun>()
    for (const entry of messages) {
      if (entry.role !== 'toolResult') {continue}
      const durationMs = Object.hasOwn(view.tools, entry.toolCallId) ? view.tools[entry.toolCallId].durationMs : undefined
      if (durationMs !== undefined) {
        timings.set(entry.toolCallId, { toolCallId: entry.toolCallId, toolName: entry.toolName, args: {}, running: false, durationMs })
      }
    }
    savedView.tools = Object.fromEntries(timings)
    const title = readablePrompt(session.title) || t('memory.untitled')
    const markdown = formatSessionMarkdown({ title, view: savedView, t })
    if (new Blob([markdown]).size > maxBytes) {throw limit}
    const filename = exportMarkdownFilename(title)
    await yieldToBrowser()
    check()
    return { markdown, filename }
  } finally {
    clearTimeout(timer)
    dispose()
  }
}
