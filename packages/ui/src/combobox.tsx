import { Combobox as BaseCombobox } from '@base-ui/react/combobox'
import * as stylex from '@stylexjs/stylex'
import { useId } from 'react'
import { cx, surface } from './styles'

export interface ComboboxOption {
  value: string
  label: string
}

export interface ComboboxProps {
  label: string
  placeholder: string
  options: readonly ComboboxOption[]
  emptyText: string
  onValueChange: (option: ComboboxOption | null) => void
  inputTestId?: string
}

const styles = stylex.create({
  field: {
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
  },
  inputGroup: {
    display: 'flex',
    alignItems: 'center',
    gap: 4,
  },
  list: {
    maxHeight: 240,
    overflowY: 'auto',
  },
  indicator: {
    width: 12,
  },
  empty: {
    paddingBlock: 6,
    paddingInline: 10,
    color: '#7a6f63',
  },
})

export function Combobox({
  label,
  placeholder,
  options,
  emptyText,
  onValueChange,
  inputTestId,
}: ComboboxProps) {
  const inputId = useId()
  return (
    <BaseCombobox.Root
      items={options}
      itemToStringLabel={(option: ComboboxOption) => option.label}
      onValueChange={(option: ComboboxOption | null) => onValueChange(option)}
    >
      <div {...stylex.props(styles.field)}>
        <label htmlFor={inputId} {...stylex.props(surface.label)}>
          {label}
        </label>
        <BaseCombobox.InputGroup {...stylex.props(styles.inputGroup)}>
          <BaseCombobox.Input
            id={inputId}
            placeholder={placeholder}
            data-testid={inputTestId}
            {...stylex.props(surface.input)}
          />
          <BaseCombobox.Clear aria-label="Clear" {...stylex.props(surface.button)}>
            ×
          </BaseCombobox.Clear>
          <BaseCombobox.Trigger aria-label="Show options" {...stylex.props(surface.button)}>
            ▾
          </BaseCombobox.Trigger>
        </BaseCombobox.InputGroup>
      </div>
      <BaseCombobox.Portal>
        <BaseCombobox.Positioner sideOffset={6} align="start">
          <BaseCombobox.Popup {...stylex.props(surface.popup)}>
            <BaseCombobox.Empty {...stylex.props(styles.empty)}>{emptyText}</BaseCombobox.Empty>
            <BaseCombobox.List {...stylex.props(styles.list)}>
              {(option: ComboboxOption) => (
                <BaseCombobox.Item
                  key={option.value}
                  value={option}
                  className={(state) =>
                    cx(
                      surface.item,
                      state.highlighted && surface.itemHighlighted,
                      state.disabled && surface.itemDisabled,
                    )
                  }
                >
                  <BaseCombobox.ItemIndicator {...stylex.props(styles.indicator)}>
                    ✓
                  </BaseCombobox.ItemIndicator>
                  {option.label}
                </BaseCombobox.Item>
              )}
            </BaseCombobox.List>
          </BaseCombobox.Popup>
        </BaseCombobox.Positioner>
      </BaseCombobox.Portal>
    </BaseCombobox.Root>
  )
}
