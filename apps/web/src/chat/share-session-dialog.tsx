import { Button, Dialog } from '@bangent/ui'
import { props } from '@stylexjs/stylex'
import { useState } from 'react'
import { api } from '../api'
import { useI18n } from '../i18n/locale'
import { page } from '../page-styles'
import { decision } from './decision-styles'
import { useFirstMemory } from './use-submissions'

/**
 * Sharing makes the session's own URL public. The link shows at once and is copied in the same step, since copying it is
 * why someone shares; a refusal from the server takes both back. Stopping waits for the server: a link must not look dead
 * while it still works.
 */
export function ShareSessionDialog({ id, shared, close }: { id: string; shared: boolean; close: () => void }) {
  const { t } = useI18n()
  const memory = useFirstMemory()
  const url = new URL(`/s/${encodeURIComponent(id)}`, window.location.origin).href
  const [optimistic, setOptimistic] = useState<boolean>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const isShared = optimistic ?? shared
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
    } catch { setError(t('share.copyHint')) }
  }
  const change = async (enabled: boolean) => {
    setBusy(true)
    setError('')
    if (enabled) {
      memory.leave()
      setOptimistic(true)
      void copy()
    }
    try {
      await api.sessions.setShared(id, enabled)
      if (!enabled) {return close()}
    } catch (error_) {
      setOptimistic(undefined)
      setCopied(false)
      setError(error_ instanceof Error ? error_.message : String(error_))
    }
    setBusy(false)
  }
  return <Dialog panel open onOpenChange={(open) => { if (!open) {close()} }}
    title={t('share.title')}
    description={t('share.description')}>
    <div {...props(decision.body)}>
      {isShared ? <a href={url} target="_blank" rel="noreferrer" {...props(page.link, decision.context)}>{url}</a> : null}
      {error ? <p role="alert" {...props(decision.error)}>{error}</p> : null}
      <div {...props(decision.actions)}>
        <Button style={decision.button} onClick={close}>{t('common.close')}</Button>
        {isShared ? <><Button style={[decision.button, decision.remove]} disabled={busy} onClick={() => void change(false)}>{t('share.stop')}</Button>
          <Button variant="fill" style={decision.primary} onClick={() => void copy()}>{copied ? t('files.copied') : t('share.copy')}</Button></>
          : <Button variant="fill" style={decision.primary} disabled={busy} onClick={() => void change(true)}>{t('share.create')}</Button>}
      </div>
    </div>
  </Dialog>
}
