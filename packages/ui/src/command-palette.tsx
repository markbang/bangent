import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandGroupLabel,
  CommandInput,
  CommandItem,
  CommandItemIcon,
  CommandItemText,
  CommandList,
  CommandShortcut,
} from '@ui-sdk/react/command'
import { Dialog as SdkDialog, DialogBackdrop, DialogContent, DialogTitle } from '@ui-sdk/react/dialog'
import { create, props as stylexProps } from '@stylexjs/stylex'
import { Icon } from './icons'
import type { IconName } from './icons'
import { cx, focusRing, surface, visuallyHidden } from './styles'
import { border, color, radius, shadow, space, type } from './tokens.stylex'

export type PaletteCommand = {
  value: string
  label: string
  icon?: IconName
  /** Keys that run the command anywhere in the app, like `"mod+shift+o"`; the palette only shows them. */
  shortcut?: string
  keywords?: ReadonlyArray<string>
  tone?: 'danger'
}

export type PaletteGroup = { label: string; commands: ReadonlyArray<PaletteCommand> }

export interface CommandPaletteProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  placeholder: string
  emptyText: string
  groups: ReadonlyArray<PaletteGroup>
  onRun: (value: string) => void
  onQueryChange?: (query: string) => void
}

const styles = create({
  backdrop: { position: 'fixed', inset: 0, backgroundColor: color.scrim },
  popup: {
    position: 'fixed',
    insetInline: 0,
    top: 'min(12dvh, 6rem)',
    marginInline: 'auto',
    display: 'flex',
    flexDirection: 'column',
    width: `min(36rem, calc(100% - 2 * ${space.lg}))`,
    maxHeight: `calc(100dvh - 2 * ${space.lg})`,
    borderWidth: border.hairline,
    borderStyle: 'solid',
    borderColor: color.hairline,
    borderRadius: radius.lg,
    backgroundColor: color.surface,
    color: color.ink,
    boxShadow: shadow.dialog,
    outline: 'none',
    overflow: 'hidden',
  },
  field: {
    display: 'flex',
    alignItems: 'center',
    gap: space.sm,
    paddingInline: space.md,
    borderBottomWidth: border.hairline,
    borderBottomStyle: 'solid',
    borderBottomColor: color.hairline,
    outlineOffset: `calc(-1 * ${border.rule})`,
  },
  list: { minHeight: 0, maxHeight: 'min(60dvh, 26rem)', overflowY: 'auto', padding: space.xs },
  groupLabel: {
    paddingInline: space.sm,
    paddingBlock: space.xs,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink2,
  },
  label: { display: 'flex', alignItems: 'center', gap: space.sm, minWidth: 0 },
  text: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  empty: { margin: 0, padding: space.md, fontSize: type.bodySize, lineHeight: type.bodyLineHeight, color: color.ink2 },
})

/** `"mod+shift+o"` as `aria-keyshortcuts` names it: Control on most platforms, Meta (⌘) on Apple ones. */
export function ariaKeyShortcuts(shortcut: string): string {
  const keys = shortcut.split('+').map((key) => {
    if (key === 'shift') {return 'Shift'}
    if (key === 'alt') {return 'Alt'}
    return key.length === 1 ? key.toUpperCase() : key
  })
  if (!keys.includes('mod')) {return keys.join('+')}
  return ['Control', 'Meta'].map((modifier) => keys.map((key) => (key === 'mod' ? modifier : key)).join('+')).join(' ')
}

/** One field over every command the page offers: type what you want, Enter runs it, Escape closes. */
export function CommandPalette({ open, onOpenChange, title, placeholder, emptyText, groups, onRun, onQueryChange }: CommandPaletteProps) {
  return (
    <SdkDialog open={open} onOpenChange={(next) => onOpenChange(next)}>
      <DialogBackdrop {...stylexProps(styles.backdrop)} />
      <DialogContent data-testid="command-palette" {...stylexProps(styles.popup)}>
        <DialogTitle {...stylexProps(visuallyHidden.root)}>{title}</DialogTitle>
        <Command
          onAction={(value) => {
            onOpenChange(false)
            onRun(value)
          }}
        >
          <div {...stylexProps(focusRing.field, styles.field)}>
            <Icon name="search" tone="muted" />
            <CommandInput onChange={event => onQueryChange?.(event.currentTarget.value)} aria-label={title} placeholder={placeholder} data-testid="command-input" {...stylexProps(surface.input, surface.embedded)} />
          </div>
          <CommandEmpty>
            <p {...stylexProps(styles.empty)}>{emptyText}</p>
          </CommandEmpty>
          <CommandList {...stylexProps(styles.list)}>
            {groups.filter((group) => group.commands.length > 0).map((group) => (
              <CommandGroup key={group.label}>
                <CommandGroupLabel {...stylexProps(styles.groupLabel)}>{group.label}</CommandGroupLabel>
                {group.commands.map((command) => (
                  <CommandItem
                    key={command.value}
                    value={command.value}
                    label={command.label}
                    keywords={command.keywords ? [...command.keywords] : undefined}
                    data-testid="command-item"
                    aria-keyshortcuts={command.shortcut ? ariaKeyShortcuts(command.shortcut) : undefined}
                    className={(state) => cx(surface.item, state.highlighted && surface.itemHighlighted, command.tone === 'danger' && surface.itemDanger)}
                  >
                    <span {...stylexProps(styles.label)}>
                      {command.icon ? (
                        <CommandItemIcon>
                          <Icon name={command.icon} tone={command.tone === 'danger' ? 'inherit' : 'muted'} />
                        </CommandItemIcon>
                      ) : null}
                      <CommandItemText {...stylexProps(styles.text)} />
                    </span>
                    {command.shortcut ? <CommandShortcut shortcut={command.shortcut} {...stylexProps(surface.kbd)} /> : null}
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </DialogContent>
    </SdkDialog>
  )
}
