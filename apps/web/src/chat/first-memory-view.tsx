import { isSessionPage } from '@bangent/sdk'
import type { MemoryExcerpt, SessionSummary } from '@bangent/sdk'
import { Button, Dialog, Icon } from '@bangent/ui'
import { space } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useCallback, useRef, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import { useI18n } from '../i18n/locale'
import { page } from '../page-styles'
import { styles } from './chat-page-styles'
import { decision } from './decision-styles'
import { useFirstMemory } from './use-submissions'

const layout = create({
  action: { alignSelf: 'flex-end' },
  body: { gap: space.xl },
  list: { display: 'grid', gap: space.md, margin: 0, padding: 0, listStyle: 'none' },
  text: { margin: 0, marginBlockStart: space.xs, whiteSpace: 'pre-wrap' },
})

function Excerpts({ title, rows }: { title: string; rows: ReadonlyArray<MemoryExcerpt> }) {
  const { t } = useI18n()
  const memory = useFirstMemory()
  if (!rows.length) {return null}
  return <section>
    <h3 {...props(page.heading)}>{title}</h3>
    <ul {...props(layout.list)}>
      {rows.map(({ excerpt, source, at }) => <li key={`${source}:${at}`}>
        <p dir="auto" {...props(decision.context, layout.text)}>{excerpt}</p>
        {isSessionPage(source) ? <a href={source} onClick={memory.leave} {...props(page.link)}>{t('memory.source')}</a> : null}
      </li>)}
    </ul>
  </section>
}

export function FirstMemory({ session }: { session: SessionSummary }) {
  const { t } = useI18n()
  const memory = useFirstMemory()
  const trigger = useRef<HTMLButtonElement>(null)
  // A revoked body must leave the portal before the next event, not after a transition.
  const subscribe = useCallback((notify: () => void) => {
    const unsubscribe = memory.subscribe(() => flushSync(notify))
    return () => {
      unsubscribe()
      const current = memory.snapshot()
      if (current?.id === session.id && current.dialog) {memory.hide()}
    }
  }, [memory, session.id])
  const entry = useSyncExternalStore(subscribe, memory.snapshot, () => undefined)
  if (!entry || session.shared || session.archived || session.id !== entry.id || session.project !== entry.project) {return null}
  const { dialog } = entry
  return <>
    <Button ref={trigger} variant="quiet" style={[styles.projectPicker, layout.action]} aria-haspopup="dialog" onClick={() => void memory.show()}>
      {t('memory.title')}<Icon name="chevron-down" tone="inherit" />
    </Button>
    {dialog ? <Dialog panel open title={t('memory.title')} closeLabel={t('common.close')} onOpenChange={open => {
      if (!open) {memory.hide(); trigger.current?.focus()}
    }}>
      {dialog.status === 'available' ? <div {...props(decision.body, layout.body)}>
        <p {...props(decision.scope)}>{t('memory.scope')}</p>
        {dialog.memory.summary ? <section>
          <h3 {...props(page.heading)}>{t('memory.summary')}</h3>
          <p dir="auto" {...props(layout.text)}>{dialog.memory.summary}</p>
        </section> : null}
        <Excerpts title={t('memory.pending')} rows={dialog.memory.pending} />
        <Excerpts title={t('memory.matches')} rows={dialog.memory.matches} />
      </div> : <p role="status" {...props(layout.text)}>{t(`memory.${dialog.status}`)}</p>}
    </Dialog> : null}
  </>
}
