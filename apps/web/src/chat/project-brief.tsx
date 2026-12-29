import { applyRecord } from '@bangent/sdk'
import type { SessionSnapshot, TrustQuestion, UiAnswer, UiDialog } from '@bangent/sdk'
import { Button, Dialog, Icon, Textarea } from '@bangent/ui'
import { space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { api } from '../api'
import { actionSignal } from '../api-fetch'
import { useI18n } from '../i18n/locale'
import { warn } from '../warn'
import { AskStack } from './asks'
import { decision } from './decision-styles'

const layout = create({
  project: { display: 'flex', alignItems: 'center', gap: space.sm, fontWeight: type.controlWeight, marginBlockEnd: space.xs },
  actions: { marginInlineStart: 0 },
  clear: { marginInlineEnd: 'auto' },
  status: { flexBasis: '100%' },
})

type EditorProps = { dialog: Extract<UiDialog, { method: 'editor' }>; busy: boolean; answer: (reply: UiAnswer) => void }

function Editor({ dialog, busy, answer }: EditorProps) {
  const { t } = useI18n()
  const saved = dialog.prefill ?? ''
  const [text, setText] = useState(saved)
  const field = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    if (window.matchMedia('(pointer: fine)').matches) {field.current?.focus()}
  }, [])
  const clearing = !!saved && !text.trim()
  return <>
    <Textarea ref={field} aria-label={t('brief.title')} rows={6} value={text} disabled={busy} autoComplete="off"
      placeholder={saved ? '' : t('brief.empty')} onChange={(event) => setText(event.target.value)} />
    <div {...props(decision.actions, layout.actions)}>
      {saved && text.trim() ? <Button style={[decision.button, decision.remove, layout.clear]} disabled={busy} onClick={() => answer({ value: '' })}>{t('brief.clear')}</Button> : null}
      <Button style={decision.button} disabled={busy} onClick={() => answer({ cancelled: true })}>{t('common.cancel')}</Button>
      <Button variant={clearing ? 'line' : 'fill'} style={clearing ? decision.danger : decision.primary} disabled={busy || text.trim() === saved} onClick={() => answer({ value: text })}>
        {clearing ? t('brief.clear') : t('common.save')}
      </Button>
    </div>
  </>
}

type BriefProps = { project: string; disabled: boolean; open: boolean; onOpenChange: (open: boolean) => void }

type Command = { session: string; id: string; notices: number; signal: AbortSignal }
type Step = { kind: 'trust'; question: TrustQuestion } | { kind: 'dialog'; dialog: UiDialog; command: Command }

// The command POST waits for the answer. Release its stream while editing so two tabs still have room to answer over HTTP/1.1.
async function nextStep(command: Command, snapshot: SessionSnapshot) {
  let { view } = snapshot
  const ready = () => view.promptReceipts.includes(command.id) || view.dialogs.length > 0
  if (!ready() && snapshot.cursor) {
    const signal = typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(30_000) : command.signal
    for await (const { record } of api.sessions.events(command.session, snapshot.cursor, { signal })) {
      if (record.type === 'bangent_reset' || record.type === 'bangent_moved') {break}
      view = applyRecord(view, record)
      if (ready() || view.host.status === 'exited') {break}
    }
  }
  return ready() ? view : undefined
}

function cancelDialog(command: Command, dialog: UiDialog) {
  void api.sessions.answer(command.session, dialog.id, { cancelled: true }).catch((error: unknown) => warn('Cancelling the brief editor failed', error))
}

/** Run Pi's editor in its own private command session. The new-chat composer and its first submission stay untouched. */
export function ProjectBrief({ project, disabled, open, onOpenChange }: BriefProps) {
  const { t } = useI18n()
  const trigger = useRef<HTMLButtonElement>(null)
  const session = useRef<string | undefined>(undefined)
  const active = useRef<AbortController | undefined>(undefined)
  const [step, setStep] = useState<Step>()
  const [notice, setNotice] = useState<string>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const leave = useEffectEvent(() => {
    if (step?.kind === 'dialog' && !busy && !step.command.signal.aborted) {cancelDialog(step.command, step.dialog)}
    active.current?.abort()
  })
  useEffect(() => () => leave(), [])

  const close = () => {
    active.current?.abort()
    setStep(undefined)
    onOpenChange(false)
    trigger.current?.focus()
  }
  const failed = (signal: AbortSignal, reason: unknown) => {
    if (signal.aborted) {return}
    session.current = undefined
    setError(reason instanceof Error && reason.name === 'AbortError' ? t('brief.unavailable') : reason instanceof Error ? reason.message : String(reason))
    setBusy(false)
  }
  const advance = async (command: Command, snapshot: SessionSnapshot, clearing = false) => {
    const view = await nextStep(command, snapshot)
    if (command.signal.aborted) {
      // The user dismissed the panel after the command was sent but before Pi opened the editor.
      if (view?.dialogs[0]) {cancelDialog(command, view.dialogs[0])}
      return
    }
    if (!view) {throw new Error(t('brief.unavailable'))}
    setNotice(view.noticeCount > command.notices ? view.notices.at(-1)?.message : undefined)
    if (view.promptReceipts.includes(command.id)) {return close()}
    const dialog = view.dialogs[0]
    setStep({ command, kind: 'dialog', dialog: clearing && dialog.method === 'confirm' ? { ...dialog, title: t('brief.confirmClear') } : dialog })
    setBusy(false)
  }
  const start = async (signal: AbortSignal, permission: AbortSignal) => {
    permission.throwIfAborted()
    const id = session.current ?? (await api.sessions.create({ project })).id
    if (signal.aborted) {return}
    permission.throwIfAborted()
    session.current = id
    const snapshot = await api.sessions.get(id, { signal })
    permission.throwIfAborted()
    const { session: target, view, trust } = snapshot
    if (target.project !== project || target.shared || target.archived || view.running || view.dialogs.length || view.messages.length) {
      throw new Error(t('brief.unavailable'))
    }
    signal.throwIfAborted()
    if (trust) {return setStep({ kind: 'trust', question: trust })}
    if (!snapshot.cursor) {throw new Error(view.host.error ?? t('brief.unavailable'))}
    const commands = await api.sessions.commands(id, { signal })
    if (!commands.some(command => command.source === 'extension' && command.name === 'brief')) {throw new Error(t('brief.unavailable'))}
    signal.throwIfAborted()
    permission.throwIfAborted()
    const command = { session: id, id: crypto.randomUUID(), notices: view.noticeCount, signal }
    void api.sessions.prompt(id, { text: '/brief', requestId: command.id }).catch((error_: unknown) => failed(signal, error_))
    await advance(command, snapshot)
  }
  const show = () => {
    setError(undefined)
    setNotice(undefined)
    setStep(undefined)
    setBusy(false)
    onOpenChange(true)
    active.current = new AbortController()
    const { signal } = active.current
    void start(signal, actionSignal()).catch((error_: unknown) => failed(signal, error_))
  }
  const answer = (reply: UiAnswer) => {
    if (step?.kind !== 'dialog' || busy) {return}
    if ('cancelled' in reply && error) {return close()}
    const { command, dialog } = step
    const clearing = dialog.method === 'editor' && 'value' in reply && !reply.value.trim()
    setBusy(true)
    setError(undefined)
    const permission = actionSignal()
    void api.sessions.answer(command.session, dialog.id, reply)
      .then(() => {
        permission.throwIfAborted()
        return api.sessions.get(command.session, { signal: command.signal })
      })
      .then(snapshot => advance(command, snapshot, clearing))
      .catch((error_: unknown) => failed(command.signal, error_))
  }
  const dismiss = () => {
    if (step?.kind === 'dialog') {answer({ cancelled: true })}
    else {
      if (!step) {session.current = undefined}
      close()
    }
  }
  return <>
    <Button ref={trigger} style={decision.button} aria-haspopup="dialog" aria-expanded={open} disabled={disabled} onClick={show}>
      <Icon name="pencil" tone="inherit" />{t('brief.title')}
    </Button>
    {!open && notice ? <p role="status" {...props(decision.scope, layout.status)}>{notice}</p> : null}
    {open ? <Dialog panel open title={t('brief.title')} onOpenChange={(next) => {if (!next) {dismiss()}}}>
      <div {...props(decision.body)}>
        {error || notice ? <div role="alert" {...props(decision.error)}>{error ?? notice}</div> : null}
        {step?.kind === 'dialog' && step.dialog.method === 'editor' ? <>
          <div>
            <div {...props(layout.project)}><Icon name="folder" /><bdi>{project}</bdi></div>
            <p {...props(decision.scope)}>{t('brief.scope')}</p>
          </div>
          <Editor key={step.dialog.id} dialog={step.dialog} busy={busy} answer={answer} />
        </> : <>
          {step ? <AskStack inDialog autoFocus destructive asks={[step]} onAnswer={(_, reply) => {
            if (reply.kind === 'dialog') {answer(reply.answer)}
            const signal = active.current?.signal
            if (reply.kind === 'trust' && session.current && signal) {
              setStep(undefined)
              const permission = actionSignal()
              void api.sessions.trust(session.current, reply.choice).then(() => start(signal, permission)).catch((error_: unknown) => failed(signal, error_))
            }
          }} /> : null}
          {step?.kind !== 'dialog' ? <div {...props(decision.actions)}>
            {!step && !error ? <span role="status">{t('common.loading')}</span> : null}
            <Button style={decision.button} onClick={dismiss}>{t('common.cancel')}</Button>
          </div> : null}
        </>}
      </div>
    </Dialog> : null}
  </>
}
