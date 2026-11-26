import * as stylex from '@stylexjs/stylex'
import { border, color, focus, radius, shadow, size, space, type } from './tokens.stylex'

export const focusRing = stylex.create({
  ring: {
    outlineWidth: { default: 0, ':focus-visible': focus.width },
    outlineStyle: { default: 'none', ':focus-visible': 'solid' },
    outlineColor: { default: 'transparent', ':focus-visible': color.iris },
    outlineOffset: focus.offset,
  },
})

export const surface = stylex.create({
  popup: {
    minWidth: size.menuMinWidth,
    padding: space.xs,
    borderRadius: radius.md,
    borderWidth: border.hairline,
    borderStyle: 'solid',
    borderColor: color.hairline,
    backgroundColor: color.surface,
    color: color.ink,
    boxShadow: shadow.menu,
    outline: 'none',
  },
  item: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.lg,
    paddingBlock: space.sm,
    paddingInline: space.sm,
    fontFamily: type.font,
    fontSize: type.controlSize,
    lineHeight: type.controlLineHeight,
    color: color.ink,
    borderBottomWidth: { default: border.hairline, ':last-child': 0 },
    borderBottomStyle: 'solid',
    borderBottomColor: color.hairline,
    cursor: 'default',
    userSelect: 'none',
  },
  itemHighlighted: {
    backgroundColor: color.surface2,
    color: color.ink,
  },
  itemDanger: {
    color: color.bad,
  },
  itemDisabled: {
    opacity: 0.5,
  },
  kbd: {
    fontFamily: type.monoFont,
    fontSize: type.captionSize,
    color: color.ink2,
  },
  separator: {
    height: border.hairline,
    marginBlock: space.xs,
    backgroundColor: color.hairline,
  },
  input: {
    width: '100%',
    paddingBlock: space.sm,
    paddingInline: 0,
    borderStyle: 'none',
    borderBottomWidth: border.hairline,
    borderBottomStyle: 'solid',
    borderBottomColor: color.hairline,
    borderRadius: 0,
    backgroundColor: 'transparent',
    color: color.ink,
    fontFamily: type.font,
    fontSize: type.controlSize,
    lineHeight: type.controlLineHeight,
    '::placeholder': { color: color.ink2 },
  },
  label: {
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink2,
  },
  iconButton: {
    appearance: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
    width: size.control,
    height: size.control,
    padding: 0,
    borderWidth: 0,
    borderRadius: radius.sm,
    backgroundColor: 'transparent',
    color: color.ink2,
    fontFamily: type.font,
    fontSize: type.controlSize,
    cursor: 'pointer',
  },
})

export function cx(...styles: stylex.StyleXStyles[]): string {
  return stylex.props(...styles).className ?? ''
}
