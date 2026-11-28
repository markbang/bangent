import * as stylex from '@stylexjs/stylex'
import { Icon } from './icons'
import { focusRing } from './styles'
import { breakpoint, color, size, type } from './tokens.stylex'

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
    borderRadius: 0,
    boxShadow: 'none',
    backgroundColor: { default: color.ink, ':disabled': color.hairline },
    color: { default: color.paper, ':disabled': color.ink2 },
    fontFamily: type.font,
    fontSize: type.controlSize,
    lineHeight: 1,
    cursor: { default: 'pointer', ':disabled': 'default' },
  },
})

const icon = { send: 'arrow-up', stop: 'square' } as const
const label = { send: 'Send', stop: 'Stop' } as const

/** The composer's square action: submits the form to send, or stops the running reply. */
export function SendButton({ mode, disabled = false, onClick, ...props }: SendButtonProps) {
  return (
    <button
      type={mode === 'send' ? 'submit' : 'button'}
      aria-label={label[mode]}
      disabled={disabled}
      onClick={onClick}
      {...props}
      {...stylex.props(styles.base, focusRing.ring)}
    >
      <Icon name={icon[mode]} tone="inherit" />
    </button>
  )
}
