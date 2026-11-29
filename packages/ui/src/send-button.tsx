import * as stylex from '@stylexjs/stylex'
import { Icon } from './icons'
import { focusRing } from './styles'
import { breakpoint, color, radius, size, type } from './tokens.stylex'

export interface SendButtonProps {
  mode: 'send' | 'stop'
  disabled?: boolean
  onClick?: () => void
  'data-testid'?: string
}

const styles = stylex.create({
  base: {
    appearance: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
    boxSizing: 'border-box',
    width: { default: size.composerSend, [breakpoint.compact]: size.touchTarget },
    height: { default: size.composerSend, [breakpoint.compact]: size.touchTarget },
    padding: 0,
    margin: 0,
    borderWidth: 0,
    borderRadius: radius.pill,
    boxShadow: 'none',
    backgroundColor: { default: color.iris, ':disabled': color.hairline },
    color: { default: color.onIris, ':disabled': color.ink3 },
    fontFamily: type.font,
    fontSize: type.controlSize,
    lineHeight: 1,
    cursor: { default: 'pointer', ':disabled': 'default' },
  },
  stop: { backgroundColor: color.ink, color: color.paper },
})

const icon = { send: 'arrow-up', stop: 'square' } as const
const label = { send: 'Send', stop: 'Stop' } as const

export function SendButton({ mode, disabled = false, onClick, ...props }: SendButtonProps) {
  return (
    <button
      type={mode === 'send' ? 'submit' : 'button'}
      aria-label={label[mode]}
      disabled={disabled}
      onClick={onClick}
      {...props}
      {...stylex.props(styles.base, mode === 'stop' && styles.stop, focusRing.ring)}
    >
      <Icon name={icon[mode]} size={20} tone="inherit" />
    </button>
  )
}
