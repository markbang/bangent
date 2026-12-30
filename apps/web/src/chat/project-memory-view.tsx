import { ApiError } from '@bangent/sdk'
import { Button, Icon } from '@bangent/ui'
import { space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useLayoutEffect, useRef, useState } from 'react'
import { api } from '../api'
import { actionSignal } from '../api-fetch'
import { useI18n } from '../i18n/locale'
import { decision } from './decision-styles'
import { Excerpts, MemoryReview, MemorySummary } from './memory-review'
import { usePrivateDefaults } from './private-defaults'
import { useProjectBrief } from './project-brief'
import { inventory, memoryChange, memoryReceipt } from './project-memory'
import type { Choice, Inventory } from './project-memory'
import { useLiveSessions } from './session-list-provider'

const styles = create({
  entry: {
    marginInlineStart: `calc(-1 * ${space.sm})`,
    maxWidth: '100%',
    whiteSpace: 'normal',
    overflowWrap: 'anywhere',
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
  },
  tools: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: space.sm, marginInlineStart: `calc(-1 * ${space.sm})` },
  count: { minWidth: '2ch', fontVariantNumeric: 'tabular-nums' },
  project: { marginInlineEnd: 'auto', paddingInlineStart: space.sm, fontWeight: type.controlWeight },
})

type State = {
  view?: Inventory | 'empty' | 'untrusted'
  count?: number
  error?: 'memory.readFailed' | 'memory.changed' | 'memory.unconfirmed'
  notice?: 'memory.cleared' | 'memory.forgotten'
  review?: Choice
  restore?: Choice
  saving?: boolean
}

type Editor = 'defaults' | 'brief'
type Props = { project: string; onVisit: (id: string) => void; close: () => void }

function Reader({ project, onVisit, close, edit, focus, notice }: Props & {
  edit: (editor: Editor) => void
  focus: Editor
  notice?: string
}) {
  const { t } = useI18n()
  const { guardProjectMemory } = useLiveSessions()
  const [state, setState] = useState<State>({})
  const [attempt, setAttempt] = useState(0)
  const active = useRef<AbortController>(null)
  const pending = useRef(false)
  const scoped = project !== '.' && project !== 'all'
  const { view, error: problem, review, restore, saving, count } = state
  const available = typeof view === 'object' ? view : undefined

  useLayoutEffect(() => {
    if (!scoped) {return}
    const request = new AbortController()
    const { signal } = request
    active.current = request
    const permission = actionSignal()
    let sources: Set<string> | undefined
    const invalidate = () => {
      request.abort()
      setState({ error: pending.current ? 'memory.unconfirmed' : 'memory.readFailed' })
    }
    const unguard = guardProjectMemory((id, session) => {
      if (id && sources && !sources.has(`/s/${id}`)) {return}
      if (!session || session.shared || session.archived || (sources && session.project !== project)) {invalidate()}
    })
    permission.addEventListener('abort', invalidate, { signal })
    if (permission.aborted) {invalidate()}
    else {
      void Promise.all([api.projectMemory(project, { signal }), api.projectDefaultCount(project, { signal })])
        .then(([result, defaults]) => {
          if (signal.aborted) {return}
          const next = inventory(result)
          if (next === 'untrusted' || defaults.status === 'untrusted') {setState({ view: 'untrusted' }); return}
          if (typeof next === 'object') {sources = new Set(next.sources.map(item => item.source))}
          setState({ view: next, count: defaults.count })
        }).catch(() => {if (!signal.aborted) {invalidate()}})
    }
    return () => {unguard(); request.abort()}
  }, [project, scoped, attempt, guardProjectMemory])

  const confirm = async () => {
    const signal = active.current?.signal
    if (!available || !review || pending.current || !signal || signal.aborted) {return}
    pending.current = true
    setState({ ...state, saving: true })
    try {
      const change = memoryChange(available, review)
      const result = await api.changeProjectMemory(project, change, { signal })
      if (signal.aborted) {return}
      setState({ view: memoryReceipt(result, change), count, notice: review === 'clear' ? 'memory.cleared' : 'memory.forgotten' })
    } catch (error) {
      if (signal.aborted) {return}
      setState({ error: error instanceof ApiError && error.status === 409 ? 'memory.changed' : 'memory.unconfirmed' })
    } finally {pending.current = false}
  }
  const choose = (choice: Choice) => setState({ view, count, review: choice })
  const dismiss = () => {
    if (review) {setState({ view, count, restore: review })}
    else {close()}
  }
  const returnFocus = !state.notice && !restore && !problem
  return <MemoryReview title={t('memory.entry')} project={project} review={review} restore={restore} saving={saving} canClear={!!available}
    close={dismiss} clear={() => choose('clear')} confirm={() => void confirm()} focusClose={!!state.notice}>
    <div {...props(styles.tools)}>
      <bdi {...props(styles.project)}>{project === '.' ? t('memory.workspace') : project}</bdi>
      <Button variant="quiet" aria-haspopup="dialog" aria-label={t('defaults.title')} aria-description={count ? t('memory.count', { count }) : undefined}
        data-autofocus={returnFocus && focus === 'defaults' ? '' : undefined} onClick={() => edit('defaults')}>
        <Icon name="sliders" tone="inherit" />{t('defaults.title')}<span {...props(styles.count)}>{count || null}</span>
      </Button>
      <Button variant="quiet" aria-haspopup="dialog" data-autofocus={returnFocus && focus === 'brief' ? '' : undefined} onClick={() => edit('brief')}>
        <Icon name="pencil" tone="inherit" />{t('brief.title')}
      </Button>
    </div>
    {notice ? <p role="status" {...props(decision.scope)}>{notice}</p> : null}
    {state.notice ? <div role="status">{t(state.notice)}</div> : null}
    {!scoped ? <p {...props(decision.scope)}>{t('memory.selectProject')}</p> : problem ? <div>
      <p role="alert" {...props(decision.error)}>{t(problem)}</p>
      <Button variant="quiet" autoFocus onClick={() => {setState({}); setAttempt(n => n + 1)}}>{t('common.retry')}</Button>
    </div> : !view ? <span role="status">{t('memory.checking')}</span>
      : view === 'untrusted' ? <p {...props(decision.scope)}>{t('memory.untrusted')}</p>
      : view === 'empty' ? !state.notice && <p {...props(decision.scope)}>{t('memory.none')}</p> : <>
        <MemorySummary text={view.summary} />
        <Excerpts title={t('memory.sources')} rows={view.sources} restore={restore} onForget={choose} onVisit={onVisit} />
      </>}
  </MemoryReview>
}

// Only an explicit authoring action may start the private session used by Pi's editors.
function ProjectContext({ project, close, onVisit }: Props) {
  const [editor, setEditor] = useState<Editor>()
  const [focus, setFocus] = useState<Editor>('defaults')
  const back = () => setEditor(undefined)
  const defaults = usePrivateDefaults(project, editor === 'defaults', back)
  const brief = useProjectBrief(project, editor === 'brief', back)
  if (editor) {return editor === 'defaults' ? defaults.dialog : brief.dialog}
  return <Reader project={project} onVisit={onVisit} close={close} focus={focus} notice={focus === 'brief' ? brief.notice : undefined}
    edit={next => {
      setEditor(next)
      setFocus(next)
      if (next === 'defaults') {defaults.show()} else {brief.show()}
    }} />
}

export function ProjectMemory({ project, disabled, open, onOpenChange, onVisit }: Omit<Props, 'close'> & {
  disabled: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { t } = useI18n()
  const trigger = useRef<HTMLButtonElement>(null)
  const returning = useRef(false)
  // The editor replaces the reader, so its remounted dialog no longer knows the original trigger.
  useLayoutEffect(() => {
    if (!open && returning.current) {
      returning.current = false
      trigger.current?.focus()
    }
  }, [open])
  return <>
    <Button ref={trigger} variant="quiet" style={styles.entry} aria-haspopup="dialog" aria-expanded={open} disabled={disabled} onClick={() => onOpenChange(true)}>
      {t('memory.entry')}<Icon name="arrow-up-right" tone="inherit" />
    </Button>
    {open && <ProjectContext project={project} onVisit={onVisit} close={() => {
      returning.current = true
      onOpenChange(false)
    }} />}
  </>
}
