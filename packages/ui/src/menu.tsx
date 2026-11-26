import { Menu as BaseMenu } from '@base-ui/react/menu'
import * as stylex from '@stylexjs/stylex'
import { buttonStyles } from './button'
import { cx, focusRing, surface } from './styles'

export type MenuItem = string | { label: string; shortcut?: string; tone?: 'danger' } | { separator: true }

export interface MenuProps {
  label: string
  items: readonly MenuItem[]
  onSelect: (item: string) => void
  triggerTestId?: string
}

export function Menu({ label, items, onSelect, triggerTestId }: MenuProps) {
  return (
    <BaseMenu.Root>
      <BaseMenu.Trigger
        data-testid={triggerTestId}
        className={cx(buttonStyles.base, buttonStyles.line, focusRing.ring)}
      >
        {label}
      </BaseMenu.Trigger>
      <BaseMenu.Portal>
        <BaseMenu.Positioner sideOffset={8} align="start">
          <BaseMenu.Popup {...stylex.props(surface.popup)}>
            {items.map((item, index) => {
              if (typeof item !== 'string' && 'separator' in item) {
                return <BaseMenu.Separator key={`separator-${index}`} {...stylex.props(surface.separator)} />
              }
              const entry = typeof item === 'string' ? { label: item } : item
              return (
                <BaseMenu.Item
                  key={entry.label}
                  onClick={() => onSelect(entry.label)}
                  className={(state) =>
                    cx(
                      surface.item,
                      state.highlighted && surface.itemHighlighted,
                      entry.tone === 'danger' && surface.itemDanger,
                      state.disabled && surface.itemDisabled,
                      focusRing.ring,
                    )
                  }
                >
                  {entry.label}
                  {entry.shortcut ? <kbd {...stylex.props(surface.kbd)}>{entry.shortcut}</kbd> : null}
                </BaseMenu.Item>
              )
            })}
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    </BaseMenu.Root>
  )
}
