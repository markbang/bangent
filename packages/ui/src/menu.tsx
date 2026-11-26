import { Menu as BaseMenu } from '@base-ui/react/menu'
import * as stylex from '@stylexjs/stylex'
import { cx, surface } from './styles'

export interface MenuProps {
  label: string
  items: readonly string[]
  onSelect: (item: string) => void
  triggerTestId?: string
}

export function Menu({ label, items, onSelect, triggerTestId }: MenuProps) {
  return (
    <BaseMenu.Root>
      <BaseMenu.Trigger
        data-testid={triggerTestId}
        className={(state) => cx(surface.button, state.open && surface.buttonPressed)}
      >
        {label}
      </BaseMenu.Trigger>
      <BaseMenu.Portal>
        <BaseMenu.Positioner sideOffset={6} align="start">
          <BaseMenu.Popup {...stylex.props(surface.popup)}>
            {items.map((item) => (
              <BaseMenu.Item
                key={item}
                onClick={() => onSelect(item)}
                className={(state) =>
                  cx(
                    surface.item,
                    state.highlighted && surface.itemHighlighted,
                    state.disabled && surface.itemDisabled,
                  )
                }
              >
                {item}
              </BaseMenu.Item>
            ))}
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    </BaseMenu.Root>
  )
}
