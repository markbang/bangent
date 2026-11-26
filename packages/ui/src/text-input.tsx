import { Input } from '@base-ui/react/input'
import * as stylex from '@stylexjs/stylex'
import { useId } from 'react'
import { focusRing, surface } from './styles'
import { space } from './tokens.stylex'

export interface TextInputProps {
  label: string
  placeholder?: string
  testId?: string
  hideLabel?: boolean
}

const styles = stylex.create({
  field: {
    display: 'flex',
    flexDirection: 'column',
    gap: space.xs,
  },
})

export function TextInput({ label, placeholder, testId, hideLabel = false }: TextInputProps) {
  const id = useId()
  return (
    <div {...stylex.props(styles.field)}>
      {hideLabel ? null : (
        <label htmlFor={id} {...stylex.props(surface.label)}>
          {label}
        </label>
      )}
      <Input
        id={id}
        aria-label={hideLabel ? label : undefined}
        placeholder={placeholder}
        data-testid={testId}
        {...stylex.props(surface.input, focusRing.ring)}
      />
    </div>
  )
}
