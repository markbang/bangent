import { Menu as SdkMenu, MenuContent, MenuContextTrigger, MenuItem as SdkMenuItem, MenuSeparator, MenuTrigger } from '@ui-sdk/react/menu'
import { create, props as stylexProps } from '@stylexjs/stylex'
import type { ReactElement } from 'react'
import { buttonStyles } from './button'
import { Icon } from './icons'
import type { IconName } from './icons'
import { cx, focusRing, surface } from './styles'
import { space } from './tokens.stylex'

export type MenuItem = string | { label: string; shortcut?: string; tone?: 'danger'; icon?: IconName } | { separator: true }

const styles = create({
  label: {
    display: 'flex',
    alignItems: 'center',
    gap: space.sm,
    minWidth: 0,
  },
  text: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
})

interface MenuBaseProps {
  items: ReadonlyArray<MenuItem>
  onSelect: (item: string) => void
  /** An existing focusable row can open the same menu via right click, long press or Shift+F10. */
  contextTrigger?: ReactElement
  triggerTestId?: string
  align?: 'start' | 'end'
}

/** A text trigger, or a caller-rendered element such as an `IconButton` that names itself. */
export type MenuProps = MenuBaseProps & ({ label: string; trigger?: never } | { trigger: ReactElement; label?: never })

export function Menu({ label, trigger, contextTrigger, items, onSelect, triggerTestId, align = 'start' }: MenuProps) {
  return (
    <SdkMenu>
      {contextTrigger && <MenuContextTrigger render={contextTrigger} />}
      {trigger ? (
        <MenuTrigger data-testid={triggerTestId} render={trigger} />
      ) : (
        <MenuTrigger
          data-testid={triggerTestId}
          className={cx(buttonStyles.base, buttonStyles.line, focusRing.ring)}
        >
          {label}
        </MenuTrigger>
      )}
      <MenuContent sideOffset={8} align={align} {...stylexProps(surface.popup)}>
        {items.map((item, index) => {
          if (typeof item !== 'string' && 'separator' in item) {
            return <MenuSeparator key={`separator-${index}`} {...stylexProps(surface.separator)} />
          }
          const entry = typeof item === 'string' ? { label: item } : item
          return (
            <SdkMenuItem
              key={entry.label}
              label={entry.label}
              destructive={entry.tone === 'danger'}
              onSelect={() => onSelect(entry.label)}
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
              {entry.icon ? (
                <span {...stylexProps(styles.label)}>
                  <Icon name={entry.icon} tone={entry.tone === 'danger' ? 'inherit' : 'muted'} />
                  <span {...stylexProps(styles.text)}>{entry.label}</span>
                </span>
              ) : entry.label}
              {entry.shortcut ? <kbd {...stylexProps(surface.kbd)}>{entry.shortcut}</kbd> : null}
            </SdkMenuItem>
          )
        })}
      </MenuContent>
    </SdkMenu>
  )
}
