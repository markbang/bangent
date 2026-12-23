import { useLayoutEffect, useRef, useState } from 'react'
import { ApiError } from '@bangent/sdk'
import { actionSignal } from '../api-fetch'
import type { MessageKey } from '../i18n/messages'
import type { Translate } from '../i18n/translate'
import { downloadMarkdownFile } from './export-markdown'
import { ExportReadError, readMarkdownExport } from './read-markdown-export'

type Mode = 'download' | 'copy'
type Feedback = { phase: 'reading' | 'writing' | 'done' | 'error' | 'cancelled'; text: MessageKey; mode: Mode }

export function useMarkdownExport(sessionId: string | undefined, traceEpoch: string | undefined, t: Translate) {
  const active = useRef<{ controller: AbortController; epoch: string | undefined; mode: Mode; writing: boolean } | undefined>(undefined)
  const [feedback, setFeedback] = useState<Feedback>()
  const [previousId, setPreviousId] = useState(sessionId)
  if (previousId !== sessionId) {
    setPreviousId(sessionId)
    setFeedback(undefined)
  }

  useLayoutEffect(() => {
    const abandon = () => {
      active.current?.controller.abort()
      active.current = undefined
    }
    window.addEventListener('pagehide', abandon)
    return () => {
      window.removeEventListener('pagehide', abandon)
      abandon()
    }
  }, [sessionId])

  useLayoutEffect(() => {
    const run = active.current
    if (run && !run.writing && run.epoch !== undefined && run.epoch !== traceEpoch) {
      run.controller.abort(new ExportReadError('changed'))
    }
  }, [traceEpoch])

  const start = (mode: Mode) => {
    if (sessionId === undefined || active.current) {return}
    const permission = actionSignal()
    const controller = new AbortController()
    const run = { controller, epoch: traceEpoch, mode, writing: false }
    active.current = run
    setFeedback({ phase: 'reading', text: 'export.preparing', mode })
    void (async () => {
      try {
        const { markdown, filename } = await readMarkdownExport(sessionId, t, controller.signal)
        controller.signal.throwIfAborted()
        permission.throwIfAborted()
        if (mode === 'download') {
          downloadMarkdownFile(filename, markdown)
        } else {
          run.writing = true
          setFeedback({ phase: 'writing', text: 'export.writing', mode })
          await navigator.clipboard.writeText(markdown)
        }
        if (active.current === run) {setFeedback({ phase: 'done', text: mode === 'copy' ? 'export.copied' : 'export.downloadStarted', mode })}
      } catch (error) {
        if (active.current !== run) {return}
        const reason = controller.signal.aborted ? controller.signal.reason as unknown : error
        const text: MessageKey = run.writing ? 'export.copyDenied'
          : reason instanceof ExportReadError ? `export.${reason.reason}`
          : reason instanceof ApiError && reason.status === 409 ? 'export.changed'
          : reason instanceof ApiError && reason.status === 503 ? 'export.unavailable'
          : 'export.readFailed'
        setFeedback({ phase: 'error', text, mode })
      } finally {
        if (active.current === run) {active.current = undefined}
      }
    })()
  }
  const cancel = () => {
    const run = active.current
    if (!run || run.writing) {return}
    run.controller.abort()
    active.current = undefined
    setFeedback({ phase: 'cancelled', text: 'export.cancelled', mode: run.mode })
  }
  return { feedback, start, cancel, dismiss: () => setFeedback(undefined) }
}
