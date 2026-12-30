import type { SessionSummary } from '@bangent/sdk'
import { Button, Icon } from '@bangent/ui'
import { color, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import { useI18n } from '../i18n/locale'
import { decision } from './decision-styles'
import type { MemoryInterruption } from './first-memory'
import { Excerpts, MemoryReview, MemorySummary } from './memory-review'
import { useFirstMemory } from './use-submissions'

const layout = create({
  action: {
    alignSelf: 'flex-end',
    marginBlockEnd: `calc(${space.xs} - ${space.xl})`,
    maxWidth: '100%',
    whiteSpace: 'normal',
    overflowWrap: 'anywhere',
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    fontWeight: 'normal',
    color: { default: color.ink3, ':hover': color.ink, ':focus-visible': color.ink },
  },
})

export function FirstMemory({ session, onVisit }: { session: SessionSummary; onVisit: (id: string) => void }) {
  const { t } = useI18n()
  const memory = useFirstMemory()
  const trigger = useRef<HTMLButtonElement>(null)
  const warning = useRef<HTMLParagraphElement>(null)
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
  useLayoutEffect(() => {if (lost) {warning.current?.focus()}}, [lost])
  if (session.shared || session.archived) {return null}
  if (!entry) {
    return lost?.id === session.id ? <p ref={warning} role="alert" tabIndex={-1} {...props(decision.error)}>{t(`memory.${lost.reason}`)}</p> : null
  }
  if (session.id !== entry.id || session.project !== entry.project) {return null}
  const project = entry.project === '.' ? t('memory.workspace') : entry.project
  const { dialog, review, saving, notice, restore, sources } = entry
  const close = () => {
    if (review) {return memory.cancel()}
    memory.hide()
    trigger.current?.focus()
  }
  const controls = { restore, onVisit, onForget: sources ? memory.review : undefined }
  return <>
    <Button variant="quiet" ref={trigger} style={layout.action} aria-haspopup="dialog" aria-expanded={!!dialog} onClick={() => void memory.show()}>
      {t('memory.title')}<Icon name="arrow-up-right" tone="inherit" />
    </Button>
    {dialog ? <MemoryReview title={t('memory.title')} project={project} review={review} restore={restore} saving={saving}
      canClear={!!sources} focusClose={!restore} close={close} clear={() => memory.review('clear')} confirm={() => void memory.confirm(entry)}>
      {dialog.status === 'unavailable' ? <p role="alert" {...props(decision.error)}>{t(notice === 'unknown' ? 'memory.unknown' : 'memory.unavailable')}</p>
        : dialog.status === 'checking' ? <span role="status">{t('memory.checking')}</span> : <>
          {notice ? <div role="status">{t(`memory.${notice}`)}</div> : null}
          {dialog.status === 'empty' ? notice !== 'cleared' && <div>{t(dialog.canClear ? 'memory.more' : 'memory.empty')}</div> : <>
            <p {...props(decision.scope)}>{t('memory.scope', { project })}</p>
            <MemorySummary text={dialog.memory.summary} />
            <Excerpts title={t('memory.pending')} rows={dialog.memory.pending} {...controls} />
            <Excerpts title={t('memory.matches')} rows={dialog.memory.matches} {...controls} />
          </>}
        </>}
    </MemoryReview> : null}
  </>
}
