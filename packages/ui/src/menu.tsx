import { Menu as BaseMenu } from '@base-ui/react/menu'
import { props as stylexProps } from '@stylexjs/stylex'
import type { ReactElement } from 'react'
import { buttonStyles } from './button'
import { useSheetHost } from './sheet'
import { usePortalHost } from './theme-scope'
import { cx, focusRing, surface } from './styles'

export type MenuItem = string | { label: string; shortcut?: string; tone?: 'danger' } | { separator: true }

interface MenuBaseProps {
  items: ReadonlyArray<MenuItem>
  onSelect: (item: string) => void
  triggerTestId?: string
  align?: 'start' | 'end'
}

/** A text trigger, or a caller-rendered element such as an `IconButton` that names itself. */
export type MenuProps = MenuBaseProps & ({ label: string; trigger?: never } | { trigger: ReactElement; label?: never })

export function Menu({ label, trigger, items, onSelect, triggerTestId, align = 'start' }: MenuProps) {
  const sheetHost = useSheetHost()
  const portalHost = usePortalHost()
  const host = sheetHost ?? portalHost
  return (
    <BaseMenu.Root>
      {trigger ? (
        <BaseMenu.Trigger data-testid={triggerTestId} render={trigger} />
      ) : (
        <BaseMenu.Trigger
          data-testid={triggerTestId}
          className={cx(buttonStyles.base, buttonStyles.line, focusRing.ring)}
        >
          {label}
        </BaseMenu.Trigger>
      )}
      <BaseMenu.Portal container={host}>
        <BaseMenu.Positioner sideOffset={8} align={align}>
          <BaseMenu.Popup {...stylexProps(surface.popup)}>
            {items.map((item, index) => {
              if (typeof item !== 'string' && 'separator' in item) {
                return <BaseMenu.Separator key={`separator-${index}`} {...stylexProps(surface.separator)} />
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
                  {entry.shortcut ? <kbd {...stylexProps(surface.kbd)}>{entry.shortcut}</kbd> : null}
                </BaseMenu.Item>
              )
            })}
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    </BaseMenu.Root>
  )
}
