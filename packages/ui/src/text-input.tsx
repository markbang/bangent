import { Input } from '@ui-sdk/react/input'
import { create, props as stylexProps } from '@stylexjs/stylex'
import type { StyleXStyles } from '@stylexjs/stylex'
import { useId } from 'react';
import type { ChangeEvent, FocusEvent, KeyboardEvent, Ref } from 'react';
import { focusRing, surface } from './styles'
import { space } from './tokens.stylex'

export interface TextInputProps {
  label: string
  type?: 'text' | 'password' | 'email' | 'number'
  name?: string
  autoComplete?: string
  required?: boolean
  placeholder?: string
  testId?: string
  hideLabel?: boolean
  value?: string
  onChange?: (event: ChangeEvent<HTMLInputElement>) => void
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void
  onBlur?: (event: FocusEvent<HTMLInputElement>) => void
  autoFocus?: boolean
  disabled?: boolean
  maxLength?: number
  inputRef?: Ref<HTMLInputElement>
  /** Page-level layout for the input, applied after the surface styles. */
  style?: StyleXStyles
}

const styles = create({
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
  name,
  autoComplete,
  required,
  placeholder,
  testId,
  hideLabel = false,
  value,
  onChange,
  onKeyDown,
  onBlur,
  autoFocus,
  disabled,
  maxLength,
  inputRef,
  style,
}: TextInputProps) {
  const id = useId()
  return (
    <div {...stylexProps(styles.field)}>
      {hideLabel ? null : (
        <label htmlFor={id} {...stylexProps(surface.label)}>
          {label}
        </label>
      )}
      <Input
        id={id}
        type={type}
        step={type === 'number' ? 'any' : undefined}
        inputMode={type === 'number' ? 'decimal' : undefined}
        name={name}
        autoComplete={autoComplete}
        required={required}
        ref={inputRef}
        aria-label={hideLabel ? label : undefined}
        placeholder={placeholder}
        data-testid={testId}
        value={value}
        onChange={onChange}
        onKeyDown={onKeyDown}
        onBlur={onBlur}
        autoFocus={autoFocus}
        disabled={disabled}
        maxLength={maxLength}
        {...stylexProps(surface.field, surface.input, focusRing.ring, style)}
      />
    </div>
  )
}
