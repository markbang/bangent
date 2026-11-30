import { Popover } from '@base-ui/react/popover'
import { create, props as stylexProps } from '@stylexjs/stylex'
import { useEffect } from 'react';
import type { RefObject } from 'react';
import { Icon } from './icons'
import { usePortalHost } from './theme-scope'
import { surface } from './styles'
import { border, breakpoint, color, radius, size, space, type } from './tokens.stylex'

export interface ComposerMenuOption {
  id: string
  label: string
  /** Machine-written labels, such as paths and commands. */
  mono?: boolean
  /** The option's current value, such as the model in use. */
  checked?: boolean
  /** Starts a new group: one hairline above the option. */
  separated?: boolean
}

export interface ComposerMenuProps {
  id: string
  label: string
  open: boolean
  /** The editor the popup sits above, aligned to its start edge. */
  anchor: RefObject<HTMLElement | null>
  options: ReadonlyArray<ComposerMenuOption>
  activeIndex: number
  emptyText: string
  onActiveChange: (index: number) => void
  onSelect: (index: number) => void
  onClose: () => void
}

const visibleRows = 8

export const composerOptionId = (menuId: string, index: number) => `${menuId}-option-${index}`

const styles = create({
  positioner: {
    width: `min(${size.dialogWidth}, var(--anchor-width))`,
    maxWidth: 'var(--available-width)',
    paddingBottom: space.xs,
    zIndex: 1,
  },
  popup: {
    boxSizing: 'border-box',
    width: '100%',
    minWidth: 0,
    maxHeight: `min(calc(${size.control} * ${visibleRows} + ${space.md}), var(--available-height) - ${space.xs})`,
    overflowY: 'auto',
  },
  option: {
    display: 'flex',
    alignItems: 'center',
    gap: space.sm,
    boxSizing: 'border-box',
    height: { default: size.control, [breakpoint.compact]: size.touchTarget },
    borderRadius: radius.sm,
    minWidth: 0,
    paddingBlock: 0,
    paddingInline: space.sm,
    fontFamily: type.font,
    fontSize: type.controlSize,
    lineHeight: type.controlLineHeight,
    color: color.ink2,
    cursor: 'default',
    userSelect: 'none',
  },
  label: {
    flexGrow: 1,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  mono: {
    fontFamily: type.monoFont,
  },
  check: {
    display: 'inline-flex',
    flexShrink: 0,
    color: color.iris,
  },
  separated: {
    borderTopWidth: border.hairline,
    borderTopStyle: 'solid',
    borderTopColor: color.hairline,
  },
  empty: {
    margin: 0,
    paddingBlock: space.sm,
    paddingInline: space.sm,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink3,
  },
})

/**
 * A listbox driven from the composer's textarea: focus stays in the textarea,
 * which owns the keys and points at the active option with aria-activedescendant.
 */
export function ComposerMenu({
  id,
  label,
  open,
  anchor,
  options,
  activeIndex,
  emptyText,
  onActiveChange,
  onSelect,
  onClose,
}: ComposerMenuProps) {
  const host = usePortalHost()
  useEffect(() => {
    if (open) {document.getElementById(composerOptionId(id, activeIndex))?.scrollIntoView({ block: 'nearest' })}
  }, [open, id, activeIndex])

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next, details) => {
        if (next) {return}
        const target = details.event?.target
        // oxlint-disable-next-line @nkzw/no-instanceof -- contains() requires a DOM Node, not just an EventTarget.
        if (details.reason === 'outside-press' && target instanceof Node && anchor.current?.contains(target)) {
          return
        }
        onClose()
      }}
    >
      <Popover.Portal container={host}>
        <Popover.Positioner
          anchor={anchor}
          side="top"
          align="start"
          sideOffset={0}
          collisionPadding={0}
          collisionAvoidance={{ side: 'none', align: 'shift' }}
          {...stylexProps(styles.positioner)}
        >
          <Popover.Popup
            data-testid="composer-menu"
            initialFocus={false}
            finalFocus={false}
            onMouseDown={(event) => event.preventDefault()}
            {...stylexProps(surface.popup, styles.popup)}
          >
            <div role="listbox" id={id} aria-label={label}>
              {options.length === 0 && (
                <p role="option" aria-disabled="true" data-testid="composer-menu-empty" {...stylexProps(styles.empty)}>{emptyText}</p>
              )}
              {options.map((option, index) => (
                <div
                  key={option.id}
                  id={composerOptionId(id, index)}
                  role="option"
                  aria-selected={option.checked ?? (index === activeIndex)}
                  data-selected={index === activeIndex ? 'true' : undefined}
                  data-testid="composer-option"
                  data-separated={option.separated ? 'true' : undefined}
                  onPointerMove={() => {
                    if (index !== activeIndex) {onActiveChange(index)}
                  }}
                  onClick={() => onSelect(index)}
                  {...stylexProps(styles.option, option.separated && styles.separated, index === activeIndex && surface.itemHighlighted)}
                >
                  <span {...stylexProps(styles.label, option.mono && styles.mono)}>{option.label}</span>
                  {(option.checked ?? (index === activeIndex)) ? (
                    <span data-testid="composer-option-check" aria-hidden="true" {...stylexProps(styles.check)}>
                      <Icon name="check" tone="inherit" />
                    </span>
                  ) : null}
                </div>
              ))}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}
