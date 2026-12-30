import type { UiDialog, WorkbenchQuestion } from '@bangent/sdk'
import { Button, Dialog, Icon } from '@bangent/ui'
import { color, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useI18n } from '../i18n/locale'
import { answerDialog, AskStack } from './asks'
import { decision } from './decision-styles'
import { readablePrompt } from './memory-text'
import { textOf } from './transcript'
import { createSessionSync } from './use-session'

const styles = create({
  receipt: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: space.md },
  prompt: { maxHeight: '24dvh', overflowY: 'auto' },
  pending: { color: color.ink2, fontSize: type.captionSize, lineHeight: type.captionLineHeight },
})

type Question = { dialog: UiDialog; prompt: string } | 'ask.closed' | 'ask.unavailable'

/** One explicit visit, not a transcript visit: follow the original question without caching history or marking results read. */
function Review({ item, listed, onVisit }: { item: WorkbenchQuestion; listed: boolean; onVisit: (id: string) => void }) {
  const { sessionId: id, project, method } = item
  const { t } = useI18n()
  const [question, setQuestion] = useState<Question>()
  const [feedback, setFeedback] = useState<Awaited<ReturnType<typeof answerDialog>> | 'common.loading'>()
  const receiptAction = useRef<HTMLButtonElement>(null)
  const submitting = useRef(false)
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
        if (session.id !== id || session.project !== project || session.archived || session.shared || load.snapshot.cursor === null ||
          !dialog || dialog.method !== method || (original && dialog.id !== original)) {
          return end('ask.closed')
        }
        if (original) {return}
        original = dialog.id
        const message = load.view.messages.filter(item => item.role === 'user').at(-1)
        setQuestion({ dialog, prompt: readablePrompt((message && textOf(message.content)) || session.title) })
      },
    })
    void sync.start()
    return () => abort.abort()
  }, [id, project, method, closed])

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
    {prompt && <blockquote {...props(decision.context, styles.prompt)}>{prompt}</blockquote>}
    <div inert={sending}>
      <AskStack inDialog asks={[{ kind: 'dialog', dialog }]} onAnswer={(_, reply) => {
        if (submitting.current || reply.kind !== 'dialog') {return}
        submitting.current = true
        setFeedback('common.loading')
        void answerDialog(id, dialog.id, reply.answer).then(status => {
          submitting.current = status !== 'session.answerUnconfirmed'
          setFeedback(status)
        })
      }} />
    </div>
    {feedback ? <span role={sending ? 'status' : 'alert'} {...props(sending ? styles.pending : decision.error)}>{t(feedback)}</span> : null}
    <div><Button variant="quiet" disabled={sending} onClick={() => onVisit(id)}>
      {t('home.source')}<Icon name="arrow-up-right" tone="inherit" />
    </Button></div>
  </div>
}

type Props = {
  item: WorkbenchQuestion
  sessions: ReadonlyArray<WorkbenchQuestion>
  onNext: (item: WorkbenchQuestion) => void
  onVisit: (id: string) => void
  close: () => void
}

export function HomeQuestions({ item, sessions, onNext, onVisit, close }: Props) {
  const { t } = useI18n()
  const index = sessions.findIndex(row => row.sessionId === item.sessionId)
  const next = sessions[index + 1] ?? sessions[0]
  const listed = sessions[index]?.project === item.project && sessions[index]?.method === item.method && sessions[index]?.question === item.question
  const position = index >= 0 && sessions.length > 1 ? t('ask.position', { index: index + 1, total: sessions.length }) : ''
  return <Dialog panel open title={`${t('home.waiting')} ${position}`.trim()} closeLabel={t('common.close')}
    actions={next && next.sessionId !== item.sessionId ? <Button style={decision.button} onClick={() => onNext(next)}>{t('ask.nextChat')}</Button> : null}
    onOpenChange={show => {if (!show) {close()}}}>
    <Review key={item.sessionId} item={item} listed={listed} onVisit={onVisit} />
  </Dialog>
}
