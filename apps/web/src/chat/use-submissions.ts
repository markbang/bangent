import { ApiError } from '@bangent/sdk'
import { useLayoutEffect, useRef, useState } from 'react'
import { api } from '../api'
import { translator } from '../i18n/translate'
import type { Translate } from '../i18n/translate'
import { uploadAttachment } from './attachments-client'
import { shellCommand } from './composer-model'

export type Submission = { id: string; session: string; text: string; files: ReadonlyArray<File>; behavior?: 'followUp'; error?: string }

export function useSubmissions(session: string | undefined, receipts: ReadonlyArray<string> | undefined, refresh: (() => void) | undefined, t: Translate = translator('en')) {
  const [items, setItems] = useState<Array<Submission>>([])
  const busy = useRef(new Set<string>())
  const current = useRef({ session, refresh })
  useLayoutEffect(() => { current.current = { session, refresh } }, [session, refresh])
  const [previousReceipts, setPreviousReceipts] = useState(receipts)
  if (previousReceipts !== receipts) {
    setPreviousReceipts(receipts)
    if (receipts?.length && items.some((row) => receipts.includes(row.id))) {
      setItems(items.filter((row) => !receipts.includes(row.id)))
    }
  }

  const submit = async (item: Submission) => {
    const { id, text, files, behavior } = item
    if (busy.current.has(id)) {return}
    busy.current.add(id)
    setItems((rows) => [...rows.filter((row) => row.id !== id), { ...item, error: undefined }])
    const reload = () => { if (current.current.session === item.session) {current.current.refresh?.()} }
    try {
      const shell = files.length ? undefined : shellCommand(text)
      if (shell) {await api.sessions.bash(item.session, shell.command, shell.excludeFromContext)}
      else {
        const attachments = await Promise.all(files.map(async (file) => (await uploadAttachment(item.session, file, t)).id))
        await api.sessions.prompt(item.session, { requestId: id, text, attachments, behavior })
      }
      // The live receipt hands the bubble over to Pi even when the HTTP response and SSE arrive out of order.
      if (shell) {setItems((rows) => rows.filter((row) => row.id !== id))}
      reload()
    } catch (error) {
      if (error instanceof ApiError && error.code === 'trust-required') {reload()}
      setItems((rows) => rows.map((row) => row.id === id ? { ...row, error: error instanceof Error ? error.message : String(error) } : row))
    } finally {
      busy.current.delete(id)
    }
  }
  return { pending: items.filter((row) => row.session === session && !receipts?.includes(row.id)), submit }
}
