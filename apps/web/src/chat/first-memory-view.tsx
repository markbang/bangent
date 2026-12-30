import type { MemoryExcerpt, SessionSummary } from '@bangent/sdk'
import { Button, Dialog, focusRing, Icon } from '@bangent/ui'
import { border, color, size, space } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useCallback, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import { useI18n } from '../i18n/locale'
import { page } from '../page-styles'
import { CommitButton } from './commit-button'
import { decision } from './decision-styles'
import { sourceLink } from './first-memory'
import type { MemoryEntry, MemoryInterruption } from './first-memory'
import { useFirstMemory } from './use-submissions'

const layout = create({
  action: { alignSelf: 'flex-end' },
  body: { gap: space.xl },
  list: { marginBlockStart: space.sm, gap: space.md },
  row: {
    paddingBlockEnd: { default: space.md, ':last-child': 0 },
    borderBottomWidth: { default: border.hairline, ':last-child': 0 },
    borderBottomStyle: 'solid',
    borderBottomColor: color.hairline,
  },
  text: { margin: 0, whiteSpace: 'pre-wrap' },
  detail: { marginBlockStart: space.xs },
  credit: { display: 'grid', gridTemplateColumns: `minmax(${size.touchTarget}, 1fr) auto`, gap: space.md, alignItems: 'center' },
  link: { minWidth: size.touchTarget, maxWidth: '100%', justifySelf: 'start', gap: space.xs, paddingInline: 0, paddingBlock: space.xs },
  title: { minWidth: 0, overflowWrap: 'anywhere' },
  footer: {
    width: '100%',
    paddingBlockStart: space.lg,
    borderTopWidth: border.hairline,
    borderTopStyle: 'solid',
    borderTopColor: color.hairline,
  },
  leading: { marginInlineEnd: 'auto' },
  confirm: { minHeight: size.touchTarget },
})

function Excerpts({ title, rows, entry }: { title: string; rows: ReadonlyArray<MemoryExcerpt>; entry: MemoryEntry }) {
  const { t } = useI18n()
  const memory = useFirstMemory()
  const heading = useId()
  if (!rows.length) {return null}
  return <section>
    <h3 id={heading} {...props(page.heading)}>{title}</h3>
    <ul role="list" {...props(decision.list, decision.body, layout.list)}>
      {rows.map((item, index) => {
        const link = sourceLink(item, t('memory.untitled'))
        const excerpt = `${heading}-${index}`
        return <li key={`${item.source}:${item.at}:${index}`} {...props(layout.row)}>
          <p id={excerpt} dir="auto" {...props(layout.text)}>{item.excerpt}</p>
          {link ? <div {...props(layout.credit)}>
            <a href={link.href} onClick={memory.leave} {...props(page.link, layout.link, focusRing.ring)}>
              <bdi {...props(layout.title)}>{link.title}</bdi><Icon name="arrow-up-right" tone="inherit" />
            </a>
            {entry.sources?.get(link.href)?.includes(item) ? <Button style={decision.button}
              autoFocus={entry.restore === item} aria-label={t('memory.forgetNamed', { title: link.title })}
              aria-describedby={`${heading} ${excerpt}`} onClick={() => memory.review(item)}>
              {t('memory.forget')}
            </Button> : null}
          </div> : null}
        </li>
      })}
    </ul>
  </section>
}

function Contents({ entry, project }: { entry: MemoryEntry; project: string }) {
  const { t } = useI18n()
  const { dialog, notice } = entry
  if (!dialog) {return null}
  if (dialog.status === 'unavailable') {
    return <p role="alert" {...props(decision.error)}>{t(notice === 'unknown' ? 'memory.unknown' : 'memory.unavailable')}</p>
  }
  if (dialog.status === 'checking') {return <span role="status">{t('memory.checking')}</span>}
  return <div {...props(decision.body, layout.body)}>
    {notice ? <div role="status">{t(`memory.${notice}`)}</div> : null}
    {dialog.status === 'empty' ? notice !== 'cleared' && <div>{t(dialog.canClear ? 'memory.more' : 'memory.empty')}</div> : <>
      <p {...props(decision.scope)}>{t('memory.scope', { project })}</p>
      {dialog.memory.summary ? <section>
        <h3 {...props(page.heading)}>{t('memory.summary')}</h3>
        <p dir="auto" {...props(layout.text, layout.detail)}>{dialog.memory.summary}</p>
      </section> : null}
      <Excerpts title={t('memory.pending')} rows={dialog.memory.pending} entry={entry} />
      <Excerpts title={t('memory.matches')} rows={dialog.memory.matches} entry={entry} />
    </>}
  </div>
}

export function FirstMemory({ session }: { session: SessionSummary }) {
  const { t } = useI18n()
  const memory = useFirstMemory()
  const trigger = useRef<HTMLButtonElement>(null)
  const top = useRef<HTMLDivElement>(null)
  const progress = useRef<HTMLSpanElement>(null)
  const warning = useRef<HTMLParagraphElement>(null)
  const question = useId()
  const [lost, setLost] = useState<{ id: string; reason: MemoryInterruption }>()
  // A revoked body must leave the portal before the next event, not after a transition.
  const subscribe = useCallback((notify: () => void) => {
    const unsubscribe = memory.subscribe(reason => flushSync(() => {
      setLost(reason ? { id: session.id, reason } : undefined)
      notify()
    }))
    return () => {
      unsubscribe()
      const current = memory.snapshot()
      if (current?.id === session.id && current.dialog) {memory.hide()}
    }
  }, [memory, session.id])
  const entry = useSyncExternalStore(subscribe, memory.snapshot, () => undefined)
  useLayoutEffect(() => {
    if (entry?.review || entry?.notice) {top.current?.scrollIntoView({ block: 'start' })}
  }, [entry?.review, entry?.notice])
  useLayoutEffect(() => {
    if (entry?.saving) {progress.current?.focus()}
    if (lost) {warning.current?.focus()}
  }, [entry?.saving, lost])
  if (session.shared || session.archived) {return null}
  if (!entry) {
    return lost?.id === session.id ? <p ref={warning} role="alert" tabIndex={-1} {...props(decision.error)}>{t(`memory.${lost.reason}`)}</p> : null
  }
  if (session.id !== entry.id || session.project !== entry.project) {return null}
  const project = entry.project === '.' ? t('memory.workspace') : entry.project
  const { dialog, review, saving } = entry
  const close = () => {
    if (review) {return memory.cancel()}
    memory.hide()
    trigger.current?.focus()
  }
  return <>
    <Button ref={trigger} style={[decision.button, layout.action]} aria-haspopup="dialog" aria-expanded={!!dialog} onClick={() => void memory.show()}>
      <Icon name="folder" tone="inherit" />{t('memory.title')}
    </Button>
    {dialog ? <Dialog panel open title={t('memory.title')} onOpenChange={open => {if (!open) {close()}}}
      actions={review ? <>
        <CommitButton key="confirm" variant="line" style={[decision.button, decision.danger, layout.confirm, layout.leading]} disabled={saving}
          aria-describedby={question} onClick={() => void memory.confirm(entry)}>
          {t(review === 'clear' ? 'memory.confirmClear' : 'memory.confirmForget')}
        </CommitButton>
        <Button key="cancel" style={[decision.button, layout.confirm]} disabled={saving} autoFocus aria-describedby={question} onClick={close}>
          {t('common.cancel')}
        </Button>
      </> : <div {...props(decision.actions, !!entry.sources && layout.footer)}>
        {entry.sources ? <Button key="clear" style={[decision.button, decision.remove, layout.leading]} autoFocus={entry.restore === 'clear'} onClick={() => memory.review('clear')}>
          {t('memory.clear')}
        </Button> : null}
        <Button key={dialog.status} style={decision.button} autoFocus={!entry.restore} onClick={close}>{t('common.close')}</Button>
      </div>}>
      <div ref={top} {...props(decision.body)}>
        {review ? <div id={question} aria-busy={saving} {...props(decision.body)}>
          {review === 'clear' ? <div>{t('memory.askClear', { project })}</div> : <>
            <div>{t('memory.askForget')}</div>
            <blockquote {...props(decision.context)}>
              <strong><bdi>{sourceLink(review, t('memory.untitled'))?.title}</bdi></strong>
              <p dir="auto" {...props(layout.text, layout.detail)}>{review.excerpt}</p>
            </blockquote>
          </>}
          <p {...props(decision.scope)}>{t('memory.impact')}</p>
        </div> : <Contents entry={entry} project={project} />}
        {saving ? <span role="status" tabIndex={-1} ref={progress}>{t('memory.saving')}</span> : null}
      </div>
    </Dialog> : null}
  </>
}
