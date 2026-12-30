import type { AgentMessage, FollowUp, SessionSnapshot, WorkbenchFollowUp } from '@bangent/sdk'
import { Button, Dialog, Icon, visuallyHidden } from '@bangent/ui'
import { color, size, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { Fragment, useId, useLayoutEffect, useRef, useState } from 'react'
import { api } from '../api'
import { actionSignal, currentLogin } from '../api-fetch'
import { useI18n } from '../i18n/locale'
import type { Translate } from '../i18n/translate'
import { decision } from './decision-styles'
import { followUpList } from './follow-ups'
import type { FollowUpState } from './follow-ups'

const styles = create({
  heading: { display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', columnGap: space.md, fontWeight: type.headingWeight },
  detail: { color: color.ink2, fontSize: type.captionSize, lineHeight: type.captionLineHeight, fontWeight: type.controlWeight },
  state: { display: 'inline-flex', alignItems: 'center', gap: size.iconGap },
  dot: { flexShrink: 0, width: size.dot, height: size.dot, borderRadius: '50%', backgroundColor: color.ok },
  paused: { backgroundColor: color.ember },
  reason: { margin: 0, marginTop: space.md },
})

function name(item: FollowUp, t: Translate) {
  return item.kind === 'digest' ? t('follow.digest') : `${item.repo}#${item.pr}`
}

function Schedule({ item }: { item: FollowUp }) {
  const { t, locale } = useI18n()
  return <>
    <div {...props(styles.heading)}>
      <bdi>{name(item, t)}</bdi>
      <span {...props(styles.detail, styles.state)}>
        <span {...props(styles.dot, item.paused && styles.paused)} />
        {t(item.paused ? 'follow.paused' : 'follow.running')}
      </span>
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

type Props = { close: () => void } & (
  | { snapshot: SessionSnapshot; activity?: AgentMessage }
  | { source: { item: WorkbenchFollowUp; title: string; onVisit: (id: string) => void } }
)

export function FollowUpsDialog(options: Props) {
  const { close } = options
  const source = 'source' in options ? options.source : undefined
  const snapshot = 'snapshot' in options ? options.snapshot : undefined
  const sourceId = source?.item.id
  const version = source?.item.version
  const activity = 'activity' in options ? options.activity : undefined
  const { t } = useI18n()
  const [state, setState] = useState<FollowUpState>({ status: 'loading' })
  const [target, setTarget] = useState<{ id: string; cancel: boolean }>()
  const previous = useRef<FollowUpState['status']>('loading')
  const list = useRef<ReturnType<typeof followUpList>>(undefined)
  const back = useRef<HTMLButtonElement>(null)
  const refresh = useRef<HTMLButtonElement>(null)
  const returned = useRef<HTMLButtonElement>(null)
  const description = useId()
  const session = 'snapshot' in options ? options.snapshot.session.id : options.source.item.sessionId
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
  useLayoutEffect(() => {
    if (sourceId && version) {list.current?.changed(sourceId, version)}
    else {void list.current?.refresh()}
  }, [session, snapshot, activity, sourceId, version])
  useLayoutEffect(() => {
    const before = previous.current
    previous.current = state.status
    if (state.status === 'review') {back.current?.focus()}
    else if (before === 'review' || before === 'saving') {(returned.current ?? refresh.current)?.focus()}
  }, [state.status])

  const items = state.status === 'ready' ? state.items.filter(item => !source || item.id === source.item.id) : []
  const busy = state.status === 'loading' || state.status === 'saving'
  const error = state.status === 'conflict' || state.status === 'unconfirmed' || state.status === 'unavailable' ? state.status : undefined
  const review = state.status === 'review' ? state : undefined
  const cancelling = review?.action === 'cancel'
  const actions = review ? <Fragment key={review.action}>
    <Button style={decision.button} ref={back} aria-describedby={description} onClick={() => list.current?.back()}>{t('follow.back')}</Button>
    <Button variant={cancelling ? 'line' : 'fill'} style={cancelling ? decision.danger : decision.primary}
      aria-describedby={description} onClick={() => void list.current?.confirm()}>{t(confirmLabel[review.action])}</Button>
  </Fragment> : <>
    <Button style={decision.button} ref={refresh} aria-disabled={busy} onClick={() => {if (!busy) {void list.current?.refresh()}}}>
      <Icon name="rotate-ccw" />{t('follow.refresh')}
    </Button>
    <Button style={decision.button} onClick={close}>{t('common.close')}</Button>
  </>
  return <Dialog panel open title={t('follow.title')} actions={actions} onOpenChange={open => {if (!open) {close()}}}>
      {source && <Button block variant="quiet" style={decision.value} onClick={() => source.onVisit(session)} disabled={busy}>
        {t('home.source')} · {source.title}<Icon name="arrow-up-right" tone="inherit" />
      </Button>}
      <div role="status" aria-live="polite" aria-atomic="true">
        {busy && t(state.status === 'saving' ? 'follow.saving' : 'common.loading')}
        {state.status === 'ready' && <>
          {state.cancelled && items.length > 0 && <div>{t('follow.cancelled')}</div>}
          {!items.length ? t(source ? 'home.ended' : 'follow.empty') : <span {...props(visuallyHidden.root)}>
            {items.map(item => `${name(item, t)}: ${t(item.paused ? 'follow.paused' : 'follow.running')}`).join(' · ')}
          </span>}
        </>}
      </div>
      {error && <div role="alert" {...props(decision.error)}>{t(`follow.${error}`)}</div>}
      {review && <div id={description}>
        <div {...props(decision.context)}><Schedule item={review.item} /></div>
        <p {...props(styles.reason)}>{t(reason(review))}</p>
      </div>}
      {items.length > 0 && <ul role="list" {...props(decision.list)}>
        {items.map(item => {
          const toggle = item.paused ? 'resume' : 'pause'
          const label = t(`follow.${toggle}`)
          return <li key={item.id} {...props(decision.row)}>
            <div {...props(decision.value)}><Schedule item={item} /></div>
            <div {...props(decision.actions)}>
              <Button style={decision.button} ref={target?.id === item.id && !target.cancel ? returned : undefined} aria-label={`${label} · ${name(item, t)}`}
                onClick={() => {setTarget({ id: item.id, cancel: false }); list.current?.review(item, toggle, actionSignal())}}>{label}</Button>
              <Button style={[decision.button, decision.remove]} ref={target?.id === item.id && target.cancel ? returned : undefined} aria-label={`${t('follow.cancel')} · ${name(item, t)}`}
                onClick={() => {setTarget({ id: item.id, cancel: true }); list.current?.review(item, 'cancel', actionSignal())}}>{t('follow.cancel')}</Button>
            </div>
          </li>
        })}
      </ul>}
  </Dialog>
}
