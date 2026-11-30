import { Button, Dialog } from '@bangent/ui'
import { space } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useState } from 'react'
import { api } from '../api'
import { useI18n } from '../i18n/locale'
import { page } from '../page-styles'

const styles = create({
  actions: { display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: space.sm },
  link: { overflowWrap: 'anywhere' },
})

export function ShareSessionDialog({ id, shared, close }: { id: string; shared: boolean; close: () => void }) {
  const { t } = useI18n()
  const url = new URL(`/s/${encodeURIComponent(id)}`, window.location.origin).href
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const change = async (enabled: boolean) => {
    setBusy(true)
    setError('')
    try {
      await api.sessions.setShared(id, enabled)
      if (!enabled) {close()}
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : String(error_))
    } finally { setBusy(false) }
  }
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
    } catch { setError(t('share.copyHint')) }
  }
  return <Dialog open onOpenChange={(open) => { if (!open) {close()} }}
    title={t('share.title')}
    description={t('share.description')}>
    {shared ? <a href={url} target="_blank" rel="noreferrer" {...props(page.link, styles.link)}>{url}</a> : null}
    {error ? <p role="alert">{error}</p> : null}
    <div {...props(styles.actions)}>
      <Button onClick={close}>{t('common.close')}</Button>
      {shared ? <><Button disabled={busy} onClick={() => void change(false)}>{t('share.stop')}</Button>
        <Button variant="fill" onClick={() => void copy()}>{copied ? t('files.copied') : t('share.copy')}</Button></>
        : <Button variant="fill" disabled={busy} onClick={() => void change(true)}>{t('share.create')}</Button>}
    </div>
  </Dialog>
}
