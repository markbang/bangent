import { Input } from '@base-ui/react/input'
import * as stylex from '@stylexjs/stylex'
import { useId } from 'react'
import { surface } from './styles'

export interface TextInputProps {
  label: string
  placeholder?: string
  testId?: string
}

const styles = stylex.create({
  field: {
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
  },
})

export function TextInput({ label, placeholder, testId }: TextInputProps) {
  const id = useId()
  return (
    <div {...stylex.props(styles.field)}>
      <label htmlFor={id} {...stylex.props(surface.label)}>
        {label}
      </label>
      <Input id={id} placeholder={placeholder} data-testid={testId} {...stylex.props(surface.input)} />
    </div>
  )
}
