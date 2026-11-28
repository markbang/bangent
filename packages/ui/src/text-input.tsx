import { Input } from '@base-ui/react/input'
import * as stylex from '@stylexjs/stylex'
import { useId, type ChangeEvent, type FocusEvent, type KeyboardEvent, type Ref } from 'react'
import { focusRing, surface } from './styles'
import { space } from './tokens.stylex'

export interface TextInputProps {
  label: string
  type?: 'text' | 'password'
  placeholder?: string
  testId?: string
  hideLabel?: boolean
  value?: string
  onChange?: (event: ChangeEvent<HTMLInputElement>) => void
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void
  onBlur?: (event: FocusEvent<HTMLInputElement>) => void
  autoFocus?: boolean
  maxLength?: number
  inputRef?: Ref<HTMLInputElement>
  /** Page-level layout for the input, applied after the surface styles. */
  style?: stylex.StyleXStyles
}

const styles = stylex.create({
  field: {
    display: 'flex',
    flexDirection: 'column',
    gap: space.xs,
    minWidth: 0,
  },
})

export function TextInput({
  label,
  type = 'text',
  placeholder,
  testId,
  hideLabel = false,
  value,
  onChange,
  onKeyDown,
  onBlur,
  autoFocus,
  maxLength,
  inputRef,
  style,
}: TextInputProps) {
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
        type={type}
        ref={inputRef}
        aria-label={hideLabel ? label : undefined}
        placeholder={placeholder}
        data-testid={testId}
        value={value}
        onChange={onChange}
        onKeyDown={onKeyDown}
        onBlur={onBlur}
        autoFocus={autoFocus}
        maxLength={maxLength}
        {...stylex.props(surface.input, focusRing.ring, style)}
      />
    </div>
  )
}
