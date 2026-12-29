import type { AgentMessage, FollowUp, SessionSnapshot } from '@bangent/sdk'
import { Button, Dialog, visuallyHidden } from '@bangent/ui'
import { color, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { api } from '../api'
import { actionSignal, currentLogin } from '../api-fetch'
import { useI18n } from '../i18n/locale'
import type { Translate } from '../i18n/translate'
import { followUpList } from './follow-ups'
import type { FollowUpState } from './follow-ups'

const styles = create({
  body: { minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', overflowWrap: 'anywhere', fontSize: type.bodySize, lineHeight: type.bodyLineHeight },
  list: { display: 'flex', flexDirection: 'column', gap: space.xl, listStyle: 'none', margin: 0, padding: space.xs },
  heading: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', columnGap: space.md, fontWeight: type.headingWeight },
  detail: { color: color.ink2, fontSize: type.captionSize, lineHeight: type.captionLineHeight, fontWeight: type.controlWeight },
  actions: { display: 'flex', gap: space.sm, flexWrap: 'wrap', marginTop: space.sm },
  footer: { display: 'flex', gap: space.sm, flexWrap: 'wrap', justifyContent: 'flex-end' },
  reason: { margin: 0, marginTop: space.md },
  error: { color: color.bad },
})

function name(item: FollowUp, t: Translate) {
  return item.kind === 'digest' ? t('follow.digest') : `${item.repo}#${item.pr}`
}

function Schedule({ item }: { item: FollowUp }) {
  const { t, locale } = useI18n()
  return <>
    <div {...props(styles.heading)}>
      <bdi>{name(item, t)}</bdi>
      <span {...props(styles.detail)}>{t(item.paused ? 'follow.paused' : 'follow.running')}</span>
    </div>
    <div {...props(styles.detail)}>{item.kind === 'digest' ? `${item.daily} · ${item.timeZone}` : t('follow.expires', {
      deadline: new Date(item.expires).toLocaleString(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' }),
    })}</div>
  </>
}

const confirmLabel = { pause: 'follow.confirmPause', resume: 'follow.confirmResume', cancel: 'follow.confirmCancel' } as const

function reason({ action, item }: Extract<FollowUpState, { status: 'review' }>) {
  if (action === 'cancel') {return 'follow.remove'}
  if (item.kind === 'digest') {return action === 'pause' ? 'follow.pauseDigest' : 'follow.resumeDigest'}
  return action === 'pause' ? 'follow.pauseCI' : 'follow.resumeCI'
}

export function FollowUpsDialog({ snapshot, activity, close }: {
  snapshot: SessionSnapshot
  activity?: AgentMessage
  close: () => void
}) {
  const { t } = useI18n()
  const [state, setState] = useState<FollowUpState>({ status: 'loading' })
  const [target, setTarget] = useState<{ id: string; cancel: boolean }>()
  const previous = useRef<FollowUpState['status']>('loading')
  const list = useRef<ReturnType<typeof followUpList>>(undefined)
  const back = useRef<HTMLButtonElement>(null)
  const refresh = useRef<HTMLButtonElement>(null)
  const returned = useRef<HTMLButtonElement>(null)
  const description = useId()
  const session = snapshot.session.id
  useLayoutEffect(() => {
    const controller = followUpList(api.sessions, session, currentLogin(), setState)
    list.current = controller
    const recheck = () => void controller.refresh()
    window.addEventListener('focus', recheck)
    return () => {
      controller.close()
      window.removeEventListener('focus', recheck)
    }
  }, [session])
  useLayoutEffect(() => {void list.current?.refresh()}, [session, snapshot, activity])
  useLayoutEffect(() => {
    const before = previous.current
    previous.current = state.status
    if (state.status === 'review') {back.current?.focus()}
    else if (before === 'review' || before === 'saving') {(returned.current ?? refresh.current)?.focus()}
  }, [state.status])

  const busy = state.status === 'loading' || state.status === 'saving'
  const error = state.status === 'conflict' || state.status === 'unconfirmed' || state.status === 'unavailable' ? state.status : undefined
  const review = state.status === 'review' ? state : undefined
  return <Dialog open title={t('follow.title')} onOpenChange={open => {if (!open) {close()}}}>
    <div {...props(styles.body)}>
      <div role="status" aria-live="polite" aria-atomic="true">
        {busy && t(state.status === 'saving' ? 'follow.saving' : 'common.loading')}
        {state.status === 'ready' && <>
          {state.cancelled && state.items.length > 0 && <div>{t('follow.cancelled')}</div>}
          {!state.items.length ? t('follow.empty') : <span {...props(visuallyHidden.root)}>
            {state.items.map(item => `${name(item, t)}: ${t(item.paused ? 'follow.paused' : 'follow.running')}`).join(' · ')}
          </span>}
        </>}
      </div>
      {error && <div role="alert" {...props(styles.error)}>{t(`follow.${error}`)}</div>}
      {review && <div id={description}>
        <Schedule item={review.item} />
        <p {...props(styles.reason)}>{t(reason(review))}</p>
      </div>}
      {state.status === 'ready' && state.items.length > 0 && <ul role="list" {...props(styles.list)}>
        {state.items.map(item => {
          const toggle = item.paused ? 'resume' : 'pause'
          const label = t(`follow.${toggle}`)
          return <li key={item.id}>
            <Schedule item={item} />
            <div {...props(styles.actions)}>
              <Button ref={target?.id === item.id && !target.cancel ? returned : undefined} aria-label={`${label} · ${name(item, t)}`}
                onClick={() => {setTarget({ id: item.id, cancel: false }); list.current?.review(item, toggle, actionSignal())}}>{label}</Button>
              <Button variant="quiet" ref={target?.id === item.id && target.cancel ? returned : undefined} aria-label={`${t('follow.cancel')} · ${name(item, t)}`}
                onClick={() => {setTarget({ id: item.id, cancel: true }); list.current?.review(item, 'cancel', actionSignal())}}>{t('follow.cancel')}</Button>
            </div>
          </li>
        })}
      </ul>}
    </div>
    <div {...props(styles.footer)}>
      {review ? <>
        <Button ref={back} aria-describedby={description} onClick={() => list.current?.back()}>{t('follow.back')}</Button>
        <Button variant="fill" aria-describedby={description} onClick={() => void list.current?.confirm()}>{t(confirmLabel[review.action])}</Button>
      </> : <>
        <Button variant="quiet" ref={refresh} aria-disabled={busy} onClick={() => {if (!busy) {void list.current?.refresh()}}}>{t('follow.refresh')}</Button>
        <Button onClick={close}>{t('common.close')}</Button>
      </>}
    </div>
  </Dialog>
}
