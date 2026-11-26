import * as stylex from '@stylexjs/stylex'
import type { ButtonHTMLAttributes } from 'react'
import { focusRing } from './styles'
import { border, color, radius, size, space, type } from './tokens.stylex'

export type ButtonVariant = 'fill' | 'line' | 'quiet' | 'iris'

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className' | 'style'> {
  variant?: ButtonVariant
  'data-testid'?: string
}

export const buttonStyles = stylex.create({
  base: {
    appearance: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
    height: size.control,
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
})

export function Button({ variant = 'line', type: buttonType = 'button', ...props }: ButtonProps) {
  return (
    <button
      type={buttonType}
      {...props}
      {...stylex.props(buttonStyles.base, buttonStyles[variant], focusRing.ring)}
    />
  )
}
