import { border, color, size } from '@bangent/ui/tokens.stylex'
import { create } from '@stylexjs/stylex'

/**
 * Every rail row, whatever its content, starts its icon or label at `size.railInset` from the row's edge, so the brand mark,
 * icons and titles share one left line. The current marker is a shadow inside the row, so it never moves the content.
 */
export const railStyles = create({
  item: {
    borderWidth: 0,
    paddingInline: size.railInset,
  },
  current: {
    backgroundColor: color.surface2,
    color: color.ink,
    boxShadow: `inset ${border.rule} 0 0 0 ${color.ink}`,
  },
})
