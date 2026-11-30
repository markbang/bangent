import { Button, Dialog } from '@bangent/ui'
import { space } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useState } from 'react'
import { api } from '../api'
import { page } from '../page-styles'

const styles = create({
  actions: { display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: space.sm },
  link: { overflowWrap: 'anywhere' },
})

export function ShareSessionDialog({ id, shared, close }: { id: string; shared: boolean; close: () => void }) {
  const zh = navigator.language.startsWith('zh')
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
    } catch { setError(zh ? '请选中并复制上面的链接。' : 'Select the link above to copy it.') }
  }
  return <Dialog open onOpenChange={(open) => { if (!open) {close()} }}
    title={zh ? '分享会话' : 'Share session'}
    description={zh ? '知道链接的任何人都能看到已有和后续对话正文。' : 'Anyone with the link can read past and future messages.'}>
    {shared ? <a href={url} target="_blank" rel="noreferrer" {...props(page.link, styles.link)}>{url}</a> : null}
    {error ? <p role="alert">{error}</p> : null}
    <div {...props(styles.actions)}>
      <Button onClick={close}>{zh ? '关闭' : 'Close'}</Button>
      {shared ? <><Button disabled={busy} onClick={() => void change(false)}>{zh ? '停止分享' : 'Stop sharing'}</Button>
        <Button variant="fill" onClick={() => void copy()}>{copied ? (zh ? '已复制' : 'Copied') : (zh ? '复制链接' : 'Copy link')}</Button></>
        : <Button variant="fill" disabled={busy} onClick={() => void change(true)}>{zh ? '创建分享' : 'Create share'}</Button>}
    </div>
  </Dialog>
}
