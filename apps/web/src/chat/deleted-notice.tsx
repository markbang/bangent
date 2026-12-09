import { Button, Icon } from '@bangent/ui'
import { props } from '@stylexjs/stylex'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { useI18n } from '../i18n/locale'
import { styles } from './chat-page-styles'

/** How long Undo is offered. The server keeps a deleted session restorable for longer (ADR 0035). */
export const undoMs = 10_000

/**
 * Where the delete happened, above the composer: the session is gone, and Undo (or Ctrl/⌘ Z) brings it back. It leaves
 * when its time is up, but not while focus is inside it.
 */
export function DeletedNotice({ label, onUndo, onExpire }: { label: string; onUndo: () => void; onExpire: () => void }) {
  const { t } = useI18n()
  const ref = useRef<HTMLDivElement>(null)
  const [expired, setExpired] = useState(false)
  const expire = useEffectEvent(onExpire)
  useEffect(() => {
    const timer = setTimeout(() => setExpired(true), undoMs)
    return () => clearTimeout(timer)
  }, [])
  useEffect(() => {
    if (expired && !ref.current?.contains(document.activeElement)) {expire()}
  }, [expired])
  return (
    <div
      ref={ref}
      role="status"
      data-testid="session-deleted"
      onBlur={(event) => {
        if (expired && !event.currentTarget.contains(event.relatedTarget)) {onExpire()}
      }}
      {...props(styles.status)}
    >
      <span {...props(styles.notice, styles.grow)}>{t('session.deleted', { title: label })}</span>
      <Button data-testid="undo-delete" aria-keyshortcuts="Control+Z Meta+Z" onClick={onUndo}>
        <Icon name="rotate-ccw" />
        {t('common.undo')}
      </Button>
    </div>
  )
}
