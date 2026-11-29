import { size } from '@bangent/ui/tokens.stylex'
import * as stylex from '@stylexjs/stylex'

const styles = stylex.create({
  mark: {
    display: 'block',
    backgroundImage: 'var(--bangent-mark)',
    backgroundSize: 'contain',
    backgroundRepeat: 'no-repeat',
    flexShrink: 0,
    width: size.mark,
    height: size.mark,
  },
  small: {
    width: size.markSmall,
    height: size.markSmall,
  },
})

export function BrandMark({ size: variant = 'default' }: { size?: 'default' | 'small' }) {
  return <span aria-hidden="true" {...stylex.props(styles.mark, variant === 'small' && styles.small)} />
}
