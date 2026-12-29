import type { SessionListEntry, UiDialog } from '@bangent/sdk'
import { Button, Dialog, Icon } from '@bangent/ui'
import { color, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useI18n } from '../i18n/locale'
import { answerDialog, AskStack } from './asks'
import { decision } from './decision-styles'
import { textOf } from './transcript'
import { createSessionSync } from './use-session'

const styles = create({
  trigger: {
    fontVariantNumeric: 'tabular-nums',
    borderColor: color.iris,
    color: { default: color.iris, ':enabled:active': color.irisPressed },
    backgroundColor: {
      default: color.irisWash,
      ':enabled:hover:not(:active)': { default: color.irisWash, '@media (hover: hover)': color.surface },
      ':enabled:active': color.surfacePressed,
    },
  },
  receipt: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: space.md },
  prompt: { maxHeight: '24dvh', overflowY: 'auto' },
  pending: { color: color.ink2, fontSize: type.captionSize, lineHeight: type.captionLineHeight },
})

type Question = { dialog: UiDialog; prompt: string } | 'ask.closed' | 'ask.unavailable'

/** One explicit visit, not a transcript visit: follow the original question without caching history or marking results read. */
function Review({ id, project, listed, onVisit }: { id: string; project: string; listed: boolean; onVisit: (id: string) => void }) {
  const { t } = useI18n()
  const [question, setQuestion] = useState<Question>()
  const [feedback, setFeedback] = useState<Awaited<ReturnType<typeof answerDialog>> | 'common.loading'>()
  const receiptAction = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (feedback === 'session.answerReceived' && document.activeElement === document.body) {
      receiptAction.current?.focus({ preventScroll: true })
    }
  }, [feedback])
  if (!listed && question !== 'ask.closed') {setQuestion('ask.closed')}
  const closed = typeof question === 'string'
  useEffect(() => {
    if (closed) {return}
    const abort = new AbortController()
    let original: string | undefined
    const end = (status: 'ask.closed' | 'ask.unavailable') => {
      if (abort.signal.aborted) {return}
      abort.abort()
      setQuestion(status)
    }
    const sync = createSessionSync({
      sessionId: id,
      signal: abort.signal,
      onMoved: () => end('ask.closed'),
      onDisconnect: () => end('ask.unavailable'),
      onLoad(load) {
        if (load.status === 'missing') {return end('ask.closed')}
        if (load.status !== 'ready') {return}
        const { session } = load.snapshot
        const dialog = load.view.dialogs[0]
        if (session.id !== id || session.project !== project || session.archived || load.snapshot.cursor === null || !dialog || (original && dialog.id !== original)) {
          return end('ask.closed')
        }
        if (original) {return}
        original = dialog.id
        const message = load.view.messages.filter(item => item.role === 'user').at(-1)
        setQuestion({ dialog, prompt: (message && textOf(message.content)) || session.title })
      },
    })
    void sync.start()
    return () => abort.abort()
  }, [id, project, closed])

  if (feedback === 'session.answerReceived') {
    return <div {...props(styles.receipt)}>
      <span role="status">{t(feedback)}</span>
      <Button
        ref={receiptAction}
        variant="fill"
        style={decision.primary}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && event.repeat) {event.preventDefault(); event.stopPropagation()}
        }}
        onClick={() => onVisit(id)}
      >
        {t('common.backToChat')}<Icon name="arrow-up-right" tone="inherit" />
      </Button>
    </div>
  }
  if (feedback === 'session.answerClosed') {return <p role="status">{t(feedback)}</p>}
  if (!question || typeof question === 'string') {return <p role="status">{t(feedback ?? question ?? 'common.loading')}</p>}
  const { dialog, prompt } = question
  const sending = feedback === 'common.loading'
  return <div {...props(decision.body)}>
    <blockquote {...props(decision.context, styles.prompt)}>{prompt}</blockquote>
    <div inert={sending}>
      <AskStack inDialog asks={[{ kind: 'dialog', dialog }]} onAnswer={(_, reply) => {
        if (sending || reply.kind !== 'dialog') {return}
        setFeedback('common.loading')
        void answerDialog(id, dialog.id, reply.answer).then(setFeedback)
      }} />
    </div>
    {feedback ? <span role={sending ? 'status' : 'alert'} {...props(sending ? styles.pending : decision.error)}>{t(feedback)}</span> : null}
  </div>
}

type Props = {
  project: string
  sessions: ReadonlyArray<SessionListEntry>
  disabled: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  onVisit: (id: string) => void
  onReturn: () => void
}

export function HomeQuestions({ project, sessions, disabled, open, onOpenChange, onVisit, onReturn }: Props) {
  const { t } = useI18n()
  const trigger = useRef<HTMLButtonElement>(null)
  const [id, setId] = useState<string>()
  const first = sessions[0]
  const index = sessions.findIndex(row => row.id === id)
  const next = sessions[index + 1] ?? first
  const position = index >= 0 && sessions.length > 1 ? t('ask.position', { index: index + 1, total: sessions.length }) : ''
  return <>
    {first ? <Button ref={trigger} style={[decision.button, !disabled && styles.trigger]} aria-haspopup="dialog" aria-expanded={open} disabled={disabled}
      onClick={() => {setId(first.id); onOpenChange(true)}}>
      {t('nav.waiting')} {sessions.length}<Icon name="arrow-up-right" tone="inherit" />
    </Button> : null}
    {open && id ? <Dialog panel open title={`${t('nav.waiting')} ${position}`.trim()} closeLabel={t('common.close')}
      actions={next && next.id !== id ? <Button style={decision.button} onClick={() => setId(next.id)}>{t('ask.nextChat')}</Button> : null}
      onOpenChange={show => {
        if (show) {return}
        onOpenChange(false)
        if (trigger.current) {trigger.current.focus()}
        else {onReturn()}
      }}>
      <Review key={id} id={id} project={project} listed={index >= 0} onVisit={onVisit} />
    </Dialog> : null}
  </>
}
