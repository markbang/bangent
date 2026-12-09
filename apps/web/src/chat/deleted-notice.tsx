import { Button, Icon } from '@bangent/ui'
import { props } from '@stylexjs/stylex'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { useI18n } from '../i18n/locale'
import { styles } from './chat-page-styles'
import { holdMs, undoMs } from './deleted-session'

/**
 * Where the delete happened, above the composer: what is gone, and Undo (or Ctrl/⌘ Z) to bring it back when it can be. It
 * leaves `undoMs` after `since`, later while focus is inside it, and never after `holdMs`. The deadlines count from when it
 * happened, not from when this page showed it.
 */
export function DeletedNotice({ text, since, onUndo, onExpire }: { text: string; since: number; onUndo?: () => void; onExpire: (heldFocus: boolean) => void }) {
  const { t } = useI18n()
  const ref = useRef<HTMLDivElement>(null)
  const [expired, setExpired] = useState(false)
  const expire = useEffectEvent(onExpire)
  useEffect(() => {
    const soft = setTimeout(() => setExpired(true), since + undoMs - Date.now())
    const hard = setTimeout(() => expire(ref.current?.contains(document.activeElement) ?? false), since + holdMs - Date.now())
    return () => {
      clearTimeout(soft)
      clearTimeout(hard)
    }
  }, [since])
  useEffect(() => {
    if (expired && !ref.current?.contains(document.activeElement)) {expire(false)}
  }, [expired])
  return (
    <div
      ref={ref}
      role="status"
      data-testid="session-deleted"
      onBlur={(event) => {
        if (expired && !event.currentTarget.contains(event.relatedTarget)) {onExpire(false)}
      }}
      {...props(styles.status)}
    >
      <span {...props(styles.notice, styles.grow)}>{text}</span>
      {onUndo ? (
        <Button data-testid="undo-delete" aria-keyshortcuts="Control+Z Meta+Z" onClick={onUndo}>
          <Icon name="rotate-ccw" />
          {t('common.undo')}
        </Button>
      ) : null}
    </div>
  )
}
