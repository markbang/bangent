import { Combobox as BaseCombobox } from '@base-ui/react/combobox'
import * as stylex from '@stylexjs/stylex'
import { useId } from 'react'
import { cx, focusRing, surface } from './styles'
import { color, space, type } from './tokens.stylex'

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
    width: '100%',
    display: 'flex',
    flexDirection: 'column',
    gap: space.xs,
  },
  inputGroup: {
    display: 'flex',
    alignItems: 'center',
    gap: space.xs,
  },
  list: {
    maxHeight: 'var(--available-height)',
    overflowY: 'auto',
  },
  indicator: {
    color: color.ink3,
  },
  empty: {
    paddingBlock: space.sm,
    paddingInline: space.sm,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink3,
    ':empty': { display: 'none' },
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
            {...stylex.props(surface.input, focusRing.ring)}
          />
          <BaseCombobox.Clear aria-label="Clear" {...stylex.props(surface.iconButton, focusRing.ring)}>
            ×
          </BaseCombobox.Clear>
          <BaseCombobox.Trigger aria-label="Show options" {...stylex.props(surface.iconButton, focusRing.ring)}>
            ▾
          </BaseCombobox.Trigger>
        </BaseCombobox.InputGroup>
      </div>
      <BaseCombobox.Portal>
        <BaseCombobox.Positioner sideOffset={8} align="start">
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
                  {option.label}
                  <BaseCombobox.ItemIndicator {...stylex.props(styles.indicator)}>✓</BaseCombobox.ItemIndicator>
                </BaseCombobox.Item>
              )}
            </BaseCombobox.List>
          </BaseCombobox.Popup>
        </BaseCombobox.Positioner>
      </BaseCombobox.Portal>
    </BaseCombobox.Root>
  )
}
