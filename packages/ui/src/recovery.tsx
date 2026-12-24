import { create, props } from '@stylexjs/stylex'
import { useId } from 'react'
import type { Ref } from 'react'
import { Button } from './button'
import { color, space } from './tokens.stylex'

const styles = create({
  recovery: {
    visibility: 'visible',
    backgroundColor: 'transparent',
    borderWidth: 0,
    padding: space.lg,
    color: color.ink,
    '::backdrop': { backgroundColor: 'transparent' },
  },
  actions: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: space.lg },
})

/** Only a native modal can receive focus while the whole document, including portals, is inert. */
export function RecoveryDialog({ ref, message, retryLabel, onRetry }: {
  ref: Ref<HTMLDialogElement>; message: string; retryLabel: string; onRetry: () => void
}) {
  const label = useId()
  return (
    <dialog ref={ref} aria-labelledby={label} onCancel={event => event.preventDefault()} {...props(styles.recovery)}>
      <div {...props(styles.actions)}>
        <span id={label}>{message}</span>
        <Button variant="fill" onClick={onRetry}>{retryLabel}</Button>
      </div>
    </dialog>
  )
}
