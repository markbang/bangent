import { ApiError, projectDefaultLimit, validProjectDefault } from '@bangent/sdk'
import type { ChangeProjectDefault, ProjectDefault, ProjectDefaults, TrustChoice, TrustQuestion } from '@bangent/sdk'
import { Button, Dialog, Icon, Textarea } from '@bangent/ui'
import { border, breakpoint, color, size, space } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { api } from '../api'
import { actionSignal } from '../api-fetch'
import { useI18n } from '../i18n/locale'
import { AskStack } from './asks'
import { CommitButton } from './commit-button'
import { decision } from './decision-styles'

const layout = create({
  field: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: space.sm },
  removeActions: { marginInlineStart: 0 },
  leading: { marginInlineEnd: 'auto' },
  confirm: { minHeight: size.touchTarget },
  bounds: {
    borderBlockWidth: border.hairline,
    borderBlockStyle: 'solid',
    borderBlockColor: color.hairline,
    paddingBlock: space.sm,
    scrollPaddingBlock: space.sm,
  },
  fullRow: { paddingBlock: { default: space.md, [breakpoint.stack]: space.sm } },
  feedback: { alignSelf: 'center', minWidth: 0, flexGrow: 1, flexBasis: { default: 0, [breakpoint.compact]: '100%' } },
})

type Props = { project: string; disabled: boolean; open: boolean; onOpenChange: (open: boolean) => void }
type View = ProjectDefaults | { trust: TrustQuestion } | { error: 'defaults.changed' | 'defaults.stale' | 'defaults.access' | 'defaults.unknown' | 'defaults.unavailable' }
type Edit = { action: 'add' } | { item: ProjectDefault; action: 'replace' | 'remove' }

function checkList(items: Array<ProjectDefault>) {
  if (!Array.isArray(items) || items.length > projectDefaultLimit ||
      items.some(item => typeof item.id !== 'string' || !item.id || typeof item.text !== 'string') ||
      new Set(items.map(item => item.id)).size !== items.length) {throw new Error('Invalid preference list')}
}

// A successful status alone doesn't confirm a write. Match the exact change against the observed list.
function receipt(before: Array<ProjectDefault>, after: Array<ProjectDefault>, edit: Edit, text: string) {
  checkList(after)
  const index = edit.action === 'add' ? before.length : before.findIndex(item => item.id === edit.item.id)
  const expected = [...before]
  if (edit.action === 'remove') {expected.splice(index, 1)}
  else {
    const updated = after[index]
    if (!updated?.id || before.some(item => item.id === updated.id) || updated.text !== text) {throw new Error('Missing preference')}
    expected[index] = updated
  }
  if (after.length !== expected.length || expected.some((item, i) => item.id !== after[i].id || item.text !== after[i].text)) {
    throw new Error('Unexpected preference list')
  }
  return after[index] ?? after.at(-1)
}

export function PrivateDefaults({ project, disabled, open, onOpenChange }: Props) {
  const { t } = useI18n()
  const trigger = useRef<HTMLButtonElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const fieldId = useId()
  const originalId = useId()
  const questionId = useId()
  const pending = useRef(false)
  const progress = useRef<HTMLSpanElement>(null)
  const session = useRef<string | undefined>(undefined)
  const active = useRef<AbortController | undefined>(undefined)
  const [view, setView] = useState<View>()
  const [edit, setEdit] = useState<Edit>()
  const [text, setText] = useState('')
  const [invalid, setInvalid] = useState<'defaults.invalid' | 'defaults.duplicate'>()
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<'defaults.added' | 'defaults.saved' | 'defaults.removed'>()
  const [returnTo, setReturnTo] = useState<Edit>()
  const entries = view && 'defaults' in view ? view.defaults : undefined
  const full = entries && entries.length >= projectDefaultLimit
  const fieldName = t(edit?.action === 'replace' ? 'defaults.edit' : 'defaults.value')
  const removal = edit?.action === 'remove' ? `${originalId} ${questionId}` : undefined
  useLayoutEffect(() => {
    if (saving) {progress.current?.focus()}
    else if (edit) {field.current?.focus()}
  }, [edit, invalid, saving])
  useLayoutEffect(() => () => active.current?.abort(), [])

  const load = async (choice?: TrustChoice) => {
    active.current?.abort()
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
        if (signal.aborted) {return}
        permission.throwIfAborted()
      }
      const result = await api.sessions.projectDefaults(id, project, { signal })
      permission.throwIfAborted()
      if (!('trust' in result)) {checkList(result.defaults)}
      if (!signal.aborted) {setView(result)}
    } catch {
      if (signal.aborted) {return}
      session.current = undefined
      setView({ error: 'defaults.unavailable' })
    }
  }
  const select = (next: Edit) => {
    setEdit(next)
    setText(next.action === 'add' ? '' : next.item.text)
    setInvalid(undefined)
    setNotice(undefined)
  }
  const cancel = () => {
    if (pending.current) {return}
    setReturnTo(edit)
    setEdit(undefined)
    setText('')
  }
  const save = async () => {
    const signal = active.current?.signal
    if (!session.current || !edit || !entries || invalid || pending.current || !signal || signal.aborted) {return}
    const value = text.trim()
    if (edit.action !== 'remove') {
      if (!validProjectDefault(text)) {return setInvalid('defaults.invalid')}
      if (entries.some(item => item.text === value)) {return setInvalid('defaults.duplicate')}
    }
    const expectedIds = entries.map(item => item.id)
    const change: ChangeProjectDefault = edit.action === 'add' ? { action: 'add', confirmed: true, text, expectedIds } :
      edit.action === 'remove' ? { action: 'remove', confirmed: true, id: edit.item.id, expectedIds } :
        { action: 'replace', confirmed: true, id: edit.item.id, text, expectedIds }
    pending.current = true
    setSaving(true)
    const permission = actionSignal()
    try {
      const result = await api.sessions.changeProjectDefault(session.current, project, change, { signal })
      if (signal.aborted) {return}
      permission.throwIfAborted()
      const target = receipt(entries, result.defaults, edit, value)
      setView(result)
      setNotice(edit.action === 'remove' ? 'defaults.removed' : edit.action === 'add' ? 'defaults.added' : 'defaults.saved')
      setReturnTo(target ? { item: target, action: 'replace' } : { action: 'add' })
    } catch (error) {
      if (signal.aborted) {return}
      const code = error instanceof ApiError && !permission.aborted ? error.code : undefined
      if (code === 'invalid-body' && edit.action !== 'remove') {return setInvalid('defaults.invalid')}
      if (code === 'project-default-changed') {setView({ error: edit.action === 'add' ? 'defaults.stale' : 'defaults.changed' })}
      else if (code === 'trust-required' || code === 'invalid-project' || code === 'session-not-found') {
        session.current = undefined
        setView({ error: 'defaults.access' })
      } else {setView({ error: 'defaults.unknown' })}
    } finally {
      pending.current = false
      setSaving(false)
    }
    setEdit(undefined)
    setText('')
  }
  const close = () => {
    if (edit) {return cancel()}
    active.current?.abort()
    setView(undefined)
    setEdit(undefined)
    setReturnTo(undefined)
    setText('')
    onOpenChange(false)
    trigger.current?.focus()
  }
  return <>
    <Button ref={trigger} style={decision.button} aria-haspopup="dialog" aria-expanded={open} disabled={disabled}
      onClick={() => {onOpenChange(true); void load()}}>
      <Icon name="sliders" tone="inherit" />{t('defaults.title')}
    </Button>
    {open ? <Dialog panel open title={t('defaults.title')} onOpenChange={next => {if (!next) {close()}}}
      panelBodyStyle={full && !edit ? layout.bounds : undefined}
      actions={!edit ? <>
        {notice || full ? <div role="status" {...props(layout.feedback)}>
          {notice ? <div>{t(notice)}</div> : null}
          {full ? <p {...props(decision.scope)}>{t('defaults.full')}</p> : null}
        </div> : null}
        <Button style={decision.button} onClick={close}>{t('common.close')}</Button>
        {entries && !full ? <Button variant="fill" style={decision.primary} autoFocus={!returnTo || returnTo.action === 'add'} onClick={() => select({ action: 'add' })}>
          <Icon name="plus" tone="inherit" />{t('defaults.add')}
        </Button> : null}
      </> : undefined}>
      <div {...props(decision.body)}>
        <p {...props(decision.scope)}>{t('defaults.scope', { project })}</p>
        {!view ? <span role="status">{t('common.loading')}</span>
          : 'trust' in view ? <AskStack inDialog autoFocus asks={[{ kind: 'trust', question: view.trust }]} onAnswer={(_, answer) => {
            if (answer.kind === 'trust') {void load(answer.choice)}
          }} />
          : 'error' in view ? <>
            <div role="alert" {...props(decision.error)}>{t(view.error)}</div>
            <div><Button style={decision.button} autoFocus onClick={() => void load()}>{t('defaults.reload')}</Button></div>
          </> : edit ? <form method="post" {...props(decision.body)} aria-busy={saving} onSubmit={event => {event.preventDefault(); void save()}}>
            {edit.action !== 'add' ? <blockquote id={originalId} {...props(decision.context)}>{edit.item.text}</blockquote> : null}
            {edit.action === 'remove' ? <div id={questionId}>{t('defaults.remove')}</div> : <div {...props(layout.field)}>
              <label htmlFor={fieldId}>{fieldName}</label>
              <span id={`${fieldId}-help`} role={invalid ? 'alert' : undefined} {...props(invalid ? decision.error : decision.scope)}>
                {t(invalid ?? 'defaults.hint')}
              </span>
              <Textarea id={fieldId} name="preference" required ref={field} aria-label={fieldName} aria-invalid={!!invalid}
                aria-describedby={edit.action === 'replace' ? `${originalId} ${fieldId}-help` : `${fieldId}-help`} autoComplete="off" value={text} disabled={saving}
                onKeyDown={event => {
                  if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {return}
                  event.preventDefault()
                  if (!event.repeat) {event.currentTarget.form?.requestSubmit()}
                }}
                onChange={event => {setText(event.target.value); setInvalid(undefined)}} />
            </div>}
            <div {...props(decision.actions, edit.action === 'remove' && layout.removeActions)}>
              {saving ? <span role="status" tabIndex={-1} ref={progress}>{t('defaults.saving')}</span> : null}
              {edit.action === 'remove' ? <Button type="submit" style={[decision.button, decision.danger, layout.confirm, layout.leading]}
                aria-describedby={removal} disabled={saving || !!invalid}>{t('defaults.confirm')}</Button> : null}
              <Button type="button" style={[decision.button, edit.action === 'remove' && layout.confirm]} autoFocus={edit.action === 'remove'}
                aria-describedby={removal} disabled={saving} onClick={cancel}>{t('common.cancel')}</Button>
              {edit.action !== 'remove' ? <CommitButton type="submit" variant="fill" style={decision.primary}
                disabled={saving || !!invalid || (edit.action === 'replace' && text.trim() === edit.item.text)}>
                {t('common.save')}
              </CommitButton> : null}
            </div>
          </form> : <>
            {!view.defaults.length ? <div>{t('defaults.empty')}</div> : <ul role="list" {...props(decision.list)}>
              {view.defaults.map((item, index) => <li key={item.id} {...props(decision.row, full && layout.fullRow)}>
                <span {...props(decision.value)}>{item.text}</span>
                <div {...props(decision.actions)}>
                  <Button style={decision.button} aria-label={`${t('common.edit')} ${item.text}`}
                    autoFocus={returnTo ? returnTo.action === 'replace' && returnTo.item.id === item.id : full && index === 0}
                    onClick={() => select({ item, action: 'replace' })}>
                    <Icon name="pencil" />{t('common.edit')}
                  </Button>
                  <Button style={[decision.button, decision.remove]} aria-label={`${t('common.remove')} ${item.text}`}
                    autoFocus={returnTo?.action === 'remove' && returnTo.item.id === item.id} onClick={() => select({ item, action: 'remove' })}>
                    {t('common.remove')}
                  </Button>
                </div>
              </li>)}
            </ul>}
          </>}
      </div>
    </Dialog> : null}
  </>
}
