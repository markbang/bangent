import { Combobox as BaseCombobox } from '@base-ui/react/combobox'
import * as stylex from '@stylexjs/stylex'
import { useId } from 'react'
import { Icon } from './icons'
import { cx, focusRing, surface } from './styles'
import { usePortalHost } from './theme-scope'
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
  defaultValue?: ComboboxOption
  clearLabel?: string
  showOptionsLabel?: string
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
    paddingInlineEnd: space.xs,
  },
  list: {
    maxHeight: 'var(--available-height)',
    overflowY: 'auto',
  },
  indicator: {
    display: 'inline-flex',
    color: color.iris,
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
  defaultValue,
  clearLabel = 'Clear',
  showOptionsLabel = 'Show options',
  inputTestId,
}: ComboboxProps) {
  const inputId = useId()
  const host = usePortalHost()
  return (
    <BaseCombobox.Root
      items={options}
      defaultValue={defaultValue}
      itemToStringLabel={(option: ComboboxOption) => option.label}
      onValueChange={(option: ComboboxOption | null) => onValueChange(option)}
    >
      <div {...stylex.props(styles.field)}>
        <label htmlFor={inputId} {...stylex.props(surface.label)}>
          {label}
        </label>
        <BaseCombobox.InputGroup {...stylex.props(surface.field, styles.inputGroup, focusRing.field)}>
          <BaseCombobox.Input
            id={inputId}
            placeholder={placeholder}
            data-testid={inputTestId}
            {...stylex.props(surface.input, surface.embedded)}
          />
          <BaseCombobox.Clear aria-label={clearLabel} data-icon-only="" {...stylex.props(surface.iconButton, focusRing.ring)}>
            <Icon name="x" tone="inherit" />
          </BaseCombobox.Clear>
          <BaseCombobox.Trigger
            aria-label={showOptionsLabel}
            data-icon-only=""
            {...stylex.props(surface.iconButton, focusRing.ring)}
          >
            <Icon name="chevron-down" tone="inherit" />
          </BaseCombobox.Trigger>
        </BaseCombobox.InputGroup>
      </div>
      <BaseCombobox.Portal container={host}>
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
                  <BaseCombobox.ItemIndicator {...stylex.props(styles.indicator)}>
                    <Icon name="check" tone="inherit" />
                  </BaseCombobox.ItemIndicator>
                </BaseCombobox.Item>
              )}
            </BaseCombobox.List>
          </BaseCombobox.Popup>
        </BaseCombobox.Positioner>
      </BaseCombobox.Portal>
    </BaseCombobox.Root>
  )
}
