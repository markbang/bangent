import { color, focus, size } from '@bangent/ui/tokens.stylex'
import { create } from '@stylexjs/stylex'

// Keep the focus ring inside the rail's scrolling edge without moving the common label inset.
export const railStyles = create({
  item: {
    borderWidth: 0,
    paddingInline: size.railInset,
    outlineOffset: `calc(-1 * ${focus.width})`,
  },
  current: {
    backgroundColor: color.surface,
    color: color.ink,
  },
})
