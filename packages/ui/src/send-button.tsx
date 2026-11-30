import { create, props as stylexProps } from '@stylexjs/stylex'
import { buttonStyles } from './button'
import { Icon } from './icons'
import { focusRing } from './styles'
import { border, breakpoint, pointer, radius, size, space } from './tokens.stylex'

export interface SendButtonProps {
  mode: 'send' | 'stop'
  label: string
  disabled?: boolean
  onClick?: () => void
  'data-testid'?: string
}

const styles = create({
  base: {
    appearance: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
    boxSizing: 'border-box',
    width: { default: size.composerSend, [breakpoint.compact]: size.touchTarget, [breakpoint.stack]: size.touchTarget, [pointer.coarse]: size.touchTarget },
    height: { default: size.composerSend, [breakpoint.compact]: size.touchTarget, [breakpoint.stack]: size.touchTarget, [pointer.coarse]: size.touchTarget },
    padding: 0,
    margin: 0,
    backgroundClip: 'padding-box',
    borderStyle: 'solid',
    borderColor: 'transparent',
    borderWidth: { default: border.rule, [breakpoint.compact]: space.sm },
    borderRadius: { default: `calc(${radius.sm} + ${border.rule})`, [breakpoint.compact]: `calc(${radius.sm} + ${space.sm})` },
    boxShadow: 'none',
    lineHeight: 1,
    cursor: { default: 'pointer', ':disabled': 'default' },
  },
})

const icon = { send: 'arrow-up', stop: 'square' } as const
export function SendButton({ mode, label, disabled = false, onClick, ...props }: SendButtonProps) {
  return (
    <button
      type={mode === 'send' ? 'submit' : 'button'}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      {...props}
      {...stylexProps(styles.base, buttonStyles.fill, disabled && buttonStyles.disabled, focusRing.ring)}
    >
      <Icon name={icon[mode]} tone="inherit" />
    </button>
  )
}
