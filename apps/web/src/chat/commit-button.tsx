import { Button } from '@bangent/ui'
import type { ButtonProps } from '@bangent/ui'
import { color } from '@bangent/ui/tokens.stylex'
import { create } from '@stylexjs/stylex'
import { useLayoutEffect, useState } from 'react'
import type { PointerEvent } from 'react'

const held = create({
  fill: { backgroundColor: color.inkHover },
  line: { backgroundColor: color.surfacePressed, transitionDuration: '0s' },
})

type Props = Pick<ButtonProps, 'children' | 'disabled' | 'type' | 'onClick' | 'aria-describedby' | 'style'> & { variant: 'fill' | 'line' }

// Touch can reach a button without ever matching :active. Only mirror the contact, not activation.
export function CommitButton({ variant, style, disabled, ...props }: Props) {
  const [finger, setFinger] = useState<number>()
  const release = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.pointerId === finger) {setFinger(undefined)}
  }
  useLayoutEffect(() => {
    if (finger === undefined) {return}
    const reset = () => setFinger(undefined)
    if (disabled) {return reset()}
    const events = new AbortController()
    const options = { signal: events.signal }
    window.addEventListener('blur', reset, options)
    window.addEventListener('pagehide', reset, options)
    document.addEventListener('visibilitychange', reset, options)
    return () => events.abort()
  }, [finger, disabled])
  return <Button {...props} variant={variant} disabled={disabled} style={[style, !disabled && finger !== undefined && held[variant]]}
    onPointerDown={event => {
      if (event.pointerType === 'touch' && event.isPrimary && event.currentTarget.matches(':enabled')) {setFinger(event.pointerId)}
    }}
    onPointerMove={event => {
      if (event.pointerId === finger && !event.currentTarget.contains(document.elementFromPoint(event.clientX, event.clientY))) {release(event)}
    }}
    onPointerUp={release} onPointerCancel={release} onPointerLeave={release} onLostPointerCapture={release} onBlur={() => setFinger(undefined)} />
}
