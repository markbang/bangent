import type { Workbench, WorkbenchFollowUp, WorkbenchQuestion } from '@bangent/sdk'
import { Button, Dialog, Icon } from '@bangent/ui'
import { color, size, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { Fragment, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import { api } from '../api'
import { currentLogin } from '../api-fetch'
import { useI18n } from '../i18n/locale'
import { decision } from './decision-styles'
import { FollowUpsDialog } from './follow-ups-dialog'
import { HomeQuestions } from './home-questions'
import { readablePrompt } from './memory-text'
import { useLiveSessions } from './session-list-provider'

const styles = create({
  section: { minWidth: 0, paddingBlockStart: space.lg, paddingBlockEnd: space.sm },
  heading: {
    margin: 0,
    color: color.ink2,
    fontSize: type.controlSize,
    lineHeight: type.controlLineHeight,
    fontWeight: type.controlWeight,
  },
  trigger: { marginInlineStart: `calc(-1 * ${space.sm})`, fontVariantNumeric: 'tabular-nums', color: color.ink },
  dot: { flexShrink: 0, width: size.dot, height: size.dot, borderRadius: '50%', backgroundColor: color.ember },
  list: { marginInline: `calc(-1 * ${space.sm})` },
  row: { gap: space.md, minHeight: size.touchTarget, paddingBlock: space.sm, whiteSpace: 'normal', overflowWrap: 'anywhere' },
  main: { display: 'grid', minWidth: 0, flexGrow: 1, gap: space.xs, fontWeight: 'normal' },
  title: { fontSize: type.bodySize, lineHeight: type.bodyLineHeight, color: color.ink },
  detail: { color: color.ink2, fontSize: type.captionSize, lineHeight: type.captionLineHeight },
  source: { color: color.ink3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  status: { flexShrink: 0, maxWidth: '35%' },
  unavailable: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: space.sm, paddingBlockStart: space.lg },
})

type Item = WorkbenchQuestion | WorkbenchFollowUp
const empty: Workbench = { waiting: [], followUps: [] }

/** Only summaries travel with list changes. A project switch unmounts the entire review, including its pending reads. */
function useWorkbench(project: string | undefined, revision: number) {
  const [work, setWork] = useState<Workbench | null>()
  const [reload, setReload] = useState(0)
  const refresh = () => setReload(n => n + 1)
  useEffect(() => {
    if (!revision || document.hidden) {return}
    const abort = new AbortController()
    const sameLogin = currentLogin()
    const live = () => !abort.signal.aborted && sameLogin()
    let expiry: ReturnType<typeof setTimeout> | undefined
    void api.sessions.workbench(project, { signal: abort.signal }).then(({ waiting, followUps }) => {
      if (!live()) {return}
      const now = Date.now()
      const ongoing = followUps.filter(item => item.kind === 'digest' || item.expires > now)
      let next = Infinity
      for (const item of ongoing) {
        if (item.kind === 'ci_until_green') {next = Math.min(next, item.expires)}
      }
      if (Number.isFinite(next)) {expiry = setTimeout(refresh, next - now)}
      setWork({ waiting, followUps: ongoing })
    }).catch(() => {if (live()) {setWork(null)}})
    window.addEventListener('focus', refresh)
    return () => {
      abort.abort()
      clearTimeout(expiry)
      window.removeEventListener('focus', refresh)
    }
  }, [project, revision, reload])
  return { work, refresh }
}

export function HomeWork({ project, recent, disabled, open, onOpenChange, onVisit, onReturn }: {
  project?: string
  recent: ReactElement | null
  disabled: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  onVisit: (id: string) => void
  onReturn: () => void
}) {
  const { t } = useI18n()
  const { workRevision, guardPrivateChat } = useLiveSessions()
  const { work, refresh } = useWorkbench(project, workRevision)
  const { waiting, followUps } = work ?? empty
  const [selected, select] = useState<Item>()
  const trigger = useRef<HTMLButtonElement>(null)
  const restoring = useRef(false)
  const current = open ? selected : undefined
  const session = current?.sessionId
  const begin = (item: Item, button: HTMLButtonElement) => {
    trigger.current = button
    select(item)
    onOpenChange(true)
  }
  const close = () => {
    restoring.current = true
    select(undefined)
    onOpenChange(false)
  }
  // An answer can close its dialog before the list stream removes the last trigger.
  useLayoutEffect(() => {
    if (open) {return}
    const button = trigger.current
    if (restoring.current) {
      restoring.current = false
      if (button?.isConnected) {button.focus()}
      else {trigger.current = null; onReturn()}
    } else if (button && (!button.isConnected || document.activeElement !== button)) {
      trigger.current = null
      if (!button.isConnected && document.activeElement === document.body) {onReturn()}
    }
  }, [open, work, onReturn])
  const retire = useEffectEvent(() => {
    trigger.current = null
    close()
  })
  useLayoutEffect(() => {
    if (session) {return guardPrivateChat(session, () => retire())}
  }, [guardPrivateChat, session])

  const source = (item: Item) => {
    const scope = item.project === '.' ? t('home.workspace') : item.project
    const title = readablePrompt(item.title)
    return title ? `${scope} · ${title}` : scope
  }
  const row = (item: Item) => {
    const question = 'question' in item
    const label = question ? readablePrompt(item.question) || t('home.waiting') : item.kind === 'digest' ? `${t('follow.digest')} · ${item.daily} ${item.timeZone}` :
      t('home.watch', { target: `${item.repo}#${item.pr}` })
    return <li key={question ? item.sessionId : item.id}>
      <Button block variant="quiet" style={styles.row} aria-haspopup="dialog" disabled={disabled}
        onClick={event => begin(item, event.currentTarget)}>
        <span {...props(styles.main)}>
          <bdi {...props(styles.title)}>{label}</bdi>
          <bdi {...props(styles.detail, styles.source)}>{source(item)}</bdi>
        </span>
        {!question && <span {...props(styles.detail, styles.status)}>{t(item.paused ? 'follow.paused' : 'follow.running')}</span>}
        <Icon name="arrow-up-right" tone="inherit" />
      </Button>
    </li>
  }
  const loop = current && 'kind' in current ? followUps.find(item => item.sessionId === session && item.id === current.id) : undefined
  const sections = new Map<string, ReactElement>()
  if (work === null) {
    sections.set('retry', <div {...props(styles.unavailable, styles.detail)}>
      {t('home.unavailable')}<Button variant="quiet" onClick={refresh}>{t('common.retry')}</Button>
    </div>)
  }
  if (waiting.length > 0) {
    sections.set('waiting', <section data-testid="home-feed" aria-label={t('home.waiting')} {...props(styles.section)}>
      <h2 {...props(styles.heading)}>
        <Button variant="quiet" style={styles.trigger} aria-haspopup="dialog" disabled={disabled}
          onClick={event => begin(waiting[0], event.currentTarget)}>
          <span aria-hidden="true" {...props(styles.dot)} />{t('home.waiting')} {waiting.length}
          <Icon name="arrow-up-right" tone="inherit" />
        </Button>
      </h2>
      <ul role="list" {...props(decision.list, styles.list)}>{waiting.map(row)}</ul>
    </section>)
  }
  if (followUps.length > 0) {
    sections.set('followUps', <section data-testid="home-loops" aria-label={t('follow.title')} {...props(styles.section)}>
      <h2 {...props(styles.heading)}>{t('follow.title')}</h2>
      <ul role="list" {...props(decision.list, styles.list)}>{followUps.map(row)}</ul>
    </section>)
  }
  if (work !== undefined && recent) {sections.set('recent', recent)}
  // Start in priority order, then append new sections on reconnect rather than displacing live targets.
  const [order, setOrder] = useState<Array<string>>([])
  const visible = [...new Set([...order, ...sections.keys()])].filter(name => sections.has(name))
  if (visible.length !== order.length || visible.some((name, index) => name !== order[index])) {setOrder(visible)}
  return <>
    {visible.map(name => <Fragment key={name}>{sections.get(name)}</Fragment>)}
    {current && ('question' in current ? <HomeQuestions item={current} sessions={waiting} onNext={select} onVisit={onVisit} close={close} /> :
      loop ? <FollowUpsDialog source={{ item: loop, title: source(loop), onVisit }} close={close} /> :
      <Dialog panel open title={t('follow.title')} closeLabel={t('common.close')} onOpenChange={show => {if (!show) {close()}}}>
        <p role="status">{t(work ? 'home.ended' : 'home.unavailable')}</p>
      </Dialog>)}
  </>
}
