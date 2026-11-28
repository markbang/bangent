import * as stylex from '@stylexjs/stylex'
import type { ButtonHTMLAttributes, Ref } from 'react'
import { focusRing } from './styles'
import { border, breakpoint, color, radius, size, space, type } from './tokens.stylex'

export type ButtonVariant = 'fill' | 'line' | 'quiet' | 'iris'

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className' | 'style'> {
  variant?: ButtonVariant
  /** Full-width row with start-aligned content, for lists. */
  block?: boolean
  /** Page-level layout for this button, applied after the variant styles. */
  style?: stylex.StyleXStyles
  ref?: Ref<HTMLButtonElement>
  'data-testid'?: string
}

export const buttonStyles = stylex.create({
  base: {
    appearance: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: size.iconGap,
    minWidth: { default: 0, [breakpoint.compact]: size.touchTarget },
    height: { default: size.control, [breakpoint.compact]: size.touchTarget },
    paddingInline: space.lg,
    margin: 0,
    borderWidth: border.hairline,
    borderStyle: 'solid',
    borderColor: 'transparent',
    borderRadius: radius.sm,
    backgroundColor: 'transparent',
    fontFamily: type.font,
    fontSize: type.controlSize,
    lineHeight: type.controlLineHeight,
    fontWeight: type.controlWeight,
    whiteSpace: 'nowrap',
    cursor: 'pointer',
  },
  fill: {
    backgroundColor: color.ink,
    color: color.paper,
  },
  line: {
    borderColor: color.hairline,
    color: color.ink,
  },
  quiet: {
    paddingInline: 0,
    color: color.ink2,
  },
  iris: {
    backgroundColor: color.iris,
    color: color.onIris,
  },
  block: {
    width: '100%',
    minWidth: 0,
    justifyContent: 'flex-start',
    textAlign: 'start',
  },
  current: {
    color: color.ink,
  },
  disabled: {
    cursor: 'default',
    opacity: 0.5,
  },
})

export function Button({ variant = 'line', block = false, type: buttonType = 'button', style, ...props }: ButtonProps) {
  return (
    <button
      type={buttonType}
      {...props}
      {...stylex.props(
        buttonStyles.base,
        buttonStyles[variant],
        block && buttonStyles.block,
        props['aria-current'] !== undefined && props['aria-current'] !== false && buttonStyles.current,
        props.disabled && buttonStyles.disabled,
        focusRing.ring,
        stylex.defaultMarker(),
        style,
      )}
    />
  )
}
