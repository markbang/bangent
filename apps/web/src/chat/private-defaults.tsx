import { ApiError } from '@bangent/sdk'
import type { ProjectDefault, ProjectDefaults, TrustChoice, TrustQuestion } from '@bangent/sdk'
import { Button, Dialog, Icon, Textarea } from '@bangent/ui'
import { space } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api } from '../api'
import { actionSignal } from '../api-fetch'
import { useI18n } from '../i18n/locale'
import { AskStack } from './asks'
import { styles } from './chat-page-styles'

const layout = create({
  body: { display: 'grid', gap: space.md, padding: space.xs, overflowWrap: 'anywhere' },
  list: { display: 'grid', gap: space.lg, margin: 0, padding: 0, listStyle: 'none' },
  row: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: space.sm },
  value: { flexGrow: 1, whiteSpace: 'pre-wrap' },
  actions: { display: 'flex', gap: space.sm, marginInlineStart: 'auto', flexWrap: 'wrap' },
})

type Props = { project: string; disabled: boolean; open: boolean; onOpenChange: (open: boolean) => void }
type View = ProjectDefaults | { trust: TrustQuestion } | { error: 'defaults.changed' | 'defaults.unknown' | 'defaults.unavailable' }
type Edit = { item: ProjectDefault; action: 'replace' | 'remove' }

export function PrivateDefaults({ project, disabled, open, onOpenChange }: Props) {
  const { t } = useI18n()
  const trigger = useRef<HTMLButtonElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const session = useRef<string | undefined>(undefined)
  const active = useRef<AbortController | undefined>(undefined)
  const [view, setView] = useState<View>()
  const [edit, setEdit] = useState<Edit>()
  const [text, setText] = useState('')
  const [invalid, setInvalid] = useState(false)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<'defaults.saved' | 'defaults.removed'>()
  const [returnTo, setReturnTo] = useState<Edit>()
  useLayoutEffect(() => {if (edit) {field.current?.focus()}}, [edit])
  useEffect(() => () => active.current?.abort(), [])

  const load = async (choice?: TrustChoice) => {
    setView(undefined)
    setNotice(undefined)
    setReturnTo(undefined)
    active.current = new AbortController()
    const { signal } = active.current
    const permission = actionSignal()
    try {
      const id = session.current ?? (await api.sessions.create({ project })).id
      if (signal.aborted) {return}
      permission.throwIfAborted()
      session.current = id
      if (choice) {
        await api.sessions.trust(id, choice, project)
        permission.throwIfAborted()
      }
      const result = await api.sessions.projectDefaults(id, project, { signal })
      permission.throwIfAborted()
      if (!signal.aborted) {setView(result)}
    } catch {
      if (signal.aborted) {return}
      session.current = undefined
      setView({ error: 'defaults.unavailable' })
    }
  }
  const select = (item: ProjectDefault, action: Edit['action']) => {
    setEdit({ item, action })
    setText(item.text)
    setInvalid(false)
    setNotice(undefined)
  }
  const save = async () => {
    if (!session.current || !edit || saving) {return}
    const { item, action } = edit
    const value = text.trim()
    setSaving(true)
    try {
      const result = await api.sessions.changeProjectDefault(session.current, project, action === 'remove'
        ? { action, id: item.id, confirmed: true } : { action, id: item.id, confirmed: true, text: value })
      const updated = result.defaults.find(entry => entry.text === value)
      if (result.defaults.some(entry => entry.id === item.id) || (action === 'replace' && !updated)) {throw new Error('Missing change receipt')}
      setView(result)
      setNotice(action === 'remove' ? 'defaults.removed' : 'defaults.saved')
      setReturnTo(updated ? { item: updated, action } : undefined)
    } catch (error) {
      if (error instanceof ApiError && error.code === 'invalid-body') {return setInvalid(true)}
      setView({ error: error instanceof ApiError && error.code === 'project-default-changed' ? 'defaults.changed' : 'defaults.unknown' })
    } finally {
      setSaving(false)
    }
    setEdit(undefined)
    setText('')
  }
  const close = () => {
    if (saving) {return}
    active.current?.abort()
    setView(undefined)
    setEdit(undefined)
    setReturnTo(undefined)
    setText('')
    onOpenChange(false)
    trigger.current?.focus()
  }
  return <>
    <Button ref={trigger} variant="quiet" style={styles.projectPicker} aria-haspopup="dialog" disabled={disabled}
      onClick={() => {onOpenChange(true); void load()}}>
      <Icon name="sliders" tone="inherit" />{t('defaults.title')}
    </Button>
    {open ? <Dialog wide open title={t('defaults.title')} onOpenChange={next => {if (!next) {close()}}}>
      <div {...props(layout.body)}>
        <p {...props(styles.notice)}>{t('defaults.scope', { project })}</p>
        {!view ? <span role="status">{t('common.loading')}</span>
          : 'trust' in view ? <AskStack asks={[{ kind: 'trust', question: view.trust }]} onAnswer={(_, answer) => {
            if (answer.kind === 'trust') {void load(answer.choice)}
          }} />
          : 'error' in view ? <>
            <div role="alert" {...props(styles.error)}>{t(view.error)}</div>
            <div><Button autoFocus onClick={() => void load()}>{t('defaults.reload')}</Button></div>
          </> : edit ? <>
            <div {...props(layout.value)}>{edit.item.text}</div>
            {edit.action === 'remove' ? <div>{t('defaults.remove')}</div> : <>
              <label>{t('defaults.value')}
                <Textarea ref={field} aria-label={t('defaults.value')} autoComplete="off" value={text} disabled={saving}
                  onChange={event => {setText(event.target.value); setInvalid(false)}} />
              </label>
              {invalid ? <div role="alert" {...props(styles.error)}>{t('defaults.invalid')}</div> : null}
            </>}
            <div {...props(layout.actions)}>
              <Button autoFocus={edit.action === 'remove'} disabled={saving} onClick={() => {setReturnTo(edit); setEdit(undefined); setText('')}}>{t('common.cancel')}</Button>
              <Button variant="fill" disabled={saving || (edit.action === 'replace' && (invalid || !text.trim() || text.trim() === edit.item.text))} onClick={() => void save()}>
                {t(edit.action === 'remove' ? 'defaults.confirm' : 'common.save')}
              </Button>
            </div>
          </> : <>
            {notice ? <span role="status">{t(notice)}</span> : null}
            {!view.defaults.length ? <div>{t('defaults.empty')}</div> : <ul {...props(layout.list)}>
              {view.defaults.map(item => <li key={item.id} {...props(layout.row)}>
                <span {...props(layout.value)}>{item.text}</span>
                <div {...props(layout.actions)}>
                  <Button variant="quiet" aria-label={`${t('common.edit')} ${item.text}`} autoFocus={returnTo?.item.id === item.id && returnTo.action === 'replace'} onClick={() => select(item, 'replace')}>{t('common.edit')}</Button>
                  <Button variant="quiet" aria-label={`${t('common.remove')} ${item.text}`} autoFocus={returnTo?.item.id === item.id && returnTo.action === 'remove'} onClick={() => select(item, 'remove')}>{t('common.remove')}</Button>
                </div>
              </li>)}
            </ul>}
          </>}
        {!edit ? <div {...props(layout.actions)}><Button autoFocus={notice === 'defaults.removed'} onClick={close}>{t('common.close')}</Button></div> : null}
      </div>
    </Dialog> : null}
  </>
}
