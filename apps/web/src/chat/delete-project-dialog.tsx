import { Button, Dialog, TextInput } from '@bangent/ui'
import type { Project } from '@bangent/sdk';
import { props } from '@stylexjs/stylex'
import { useState } from 'react';
import type { FormEvent, Ref } from 'react';
import { api } from '../api'
import { useI18n } from '../i18n/locale'
import { styles } from './chat-page-styles'
import { decision } from './decision-styles'
import { useFirstMemory } from './use-submissions'

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

export function DeleteProjectDialog({ project, cancelRef, close, removed }: { project: Project; cancelRef: Ref<HTMLButtonElement>; close: () => void; removed: () => void }) {
  const { t } = useI18n()
  const memory = useFirstMemory()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy || name !== project.name || project.id === '.' || project.id === 'platform') {return}
    if (memory.snapshot()?.project === project.id) {memory.leave()}
    setBusy(true)
    setError('')
    try {
      await api.deleteProject(project.id)
    } catch (error_) {
      setBusy(false)
      setError(message(error_))
      return
    }
    removed()
  }
  return (
    <Dialog panel open onOpenChange={(open) => { if (!open && !busy) {close()} }}
      title={t('session.deleteProjectTitle', { name: project.name })}
      description={t('session.deleteProjectBody')}>
      <form onSubmit={(event) => void submit(event)} {...props(styles.dialogForm)}>
        <TextInput label={t('session.typeToConfirm', { name: project.name })} autoFocus autoComplete="off" value={name}
          disabled={busy} onChange={(event) => setName(event.target.value)} />
        {error ? <p role="alert" {...props(styles.error)}>{error}</p> : null}
        <div {...props(styles.dialogActions)}>
          <Button style={decision.button} ref={cancelRef} type="button" disabled={busy} onClick={close}>{t('common.cancel')}</Button>
          <Button type="submit" style={busy || name !== project.name ? decision.button : decision.danger} disabled={busy || name !== project.name}>{t('session.deletePermanently')}</Button>
        </div>
      </form>
    </Dialog>
  )
}
